import { Injectable, Logger, OnModuleInit, OnModuleDestroy, Inject } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { OUTBOX_EVENT_REPOSITORY, type OutboxEventRepository } from '../ports/outbox-event.repository';
import { TenantConnectionManager } from '../../../tenancy/tenant-connection-manager';
import { PrismaService } from '../../../database/prisma.service';
import type { DomainEventPayload } from '../../../events/domain-event';
import { DomainError, LEGACY_ERROR_CODE } from '../../../errors/domain-errors';
import { formatArMessage } from '../../../errors/error-messages.ar';
import { reportError } from '../../../monitoring/error-monitoring';

/** How often to poll every tenant's outbox_events table. */
const POLL_INTERVAL_MS = 5000;
/** Rows claimed per round trip. */
const BATCH_SIZE = 20;
/**
 * A backed-up tenant keeps claiming batches within one tick until its queue is empty or this much time went by — so a
 * busy day drains in seconds (the 2026-12-02 simulation: one batch per 5 s capped a tenant at 4 events/s and the
 * outbox lagged 3-4 minutes behind a morning of van sales), while one tenant still can't starve the rest of a tick.
 */
const TENANT_BUDGET_MS = 2000;
/** A row is marked permanently 'failed' (not retried again) once it has failed this many times. */
/** With the back-off of migration 0087 (10 s doubling, capped at 1 h) this is about 4.5 hours of retries. */
const MAX_ATTEMPTS = 12;

/**
 * The read/dispatch side of the Outbox Pattern (master doc §5/§2.7
 * [مستقر]). Polls every tenant's outbox_events table on a fixed
 * interval, claims a batch of pending rows (see
 * KyselyOutboxEventRepository.claimPending's FOR UPDATE SKIP LOCKED
 * comment), and re-emits each one on the SAME Event Bus
 * (EventEmitter2/@nestjs/event-emitter) every other integration event
 * already uses — a listener written for
 * `@OnEvent('purchases.purchase_invoice.posted')` doesn't know or care
 * whether the event reached it via this dispatcher or a direct
 * post-commit publish() call.
 *
 * The one real behavioral difference from the plain Event Bus path:
 * this uses `emitAsync()` and actually awaits + checks the result, so a
 * listener that throws causes a retry (up to MAX_ATTEMPTS) instead of a
 * silently-logged, never-retried failure — the reliability upgrade that
 * was explicitly deferred for Stage 5/6's inventory-quantity listeners
 * (see their class comments) and is now delivered for genuinely
 * financial events.
 *
 * In-process `setInterval`, not `@nestjs/schedule` (not a dependency of
 * this project, and one polling loop doesn't justify adding it) and not
 * a separate standalone worker process (this codebase's existing
 * standalone script, migration-runner.service.ts, is a one-shot CLI, not
 * a long-running daemon — introducing a second deployable process now
 * would be new deployment surface for a single-instance app). This
 * means the dispatcher only runs while the API process itself is up,
 * and if the API is ever scaled to multiple instances, every instance
 * runs its own poller — safe (never double-delivers) because of
 * FOR UPDATE SKIP LOCKED, just redundant polling work. Revisit if that
 * redundancy ever matters; not a correctness issue.
 *
 * Enumerating tenants (public.tenants, via PrismaService) is this app
 * process's first-ever runtime use of Prisma — see PrismaService's class
 * comment for why that's a deliberate, scoped exception to "tenant
 * resolution never queries public.tenants at request time."
 */
@Injectable()
export class OutboxDispatcherService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OutboxDispatcherService.name);
  private timer: ReturnType<typeof setInterval> | null = null;
  private ticking = false;
  /**
   * The currently in-flight tick(), if any — awaited by onModuleDestroy
   * below. Without this, a tick that happened to be mid-query when
   * shutdown began could still be running when
   * TenantConnectionManager.onApplicationShutdown() destroys the very
   * pg.Pool that query is using: NestJS runs every onModuleDestroy hook
   * across the whole app to completion before any onApplicationShutdown
   * hook starts, so onApplicationShutdown had no way to know this
   * still-running tick existed. Observed as "driver has already been
   * destroyed" in the log and, in the worst case, a hung `pool.end()`
   * (it waits for every checked-out client to be released) that can
   * block `app.close()` past a test's afterAll timeout. This was always
   * possible — POLL_INTERVAL_MS is short enough that a tick can land at
   * any point in a short-lived process's lifetime — awaiting it here
   * closes the race regardless of timing.
   */
  private tickPromise: Promise<void> | null = null;
  /**
   * A tick that left a tenant still backed up (its budget ran out on a full batch) starts the next round right away
   * instead of idling until the next poll: with 2 s of work per 5 s interval a busy morning drained at 40% speed — the
   * 2026-12-01 simulation's ~27 s of listener work took ~70 s (W4). Every tenant still gets its turn each round.
   */
  private followUp: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;

  constructor(
    @Inject(OUTBOX_EVENT_REPOSITORY) private readonly repository: OutboxEventRepository,
    private readonly connections: TenantConnectionManager,
    private readonly prisma: PrismaService,
    private readonly emitter: EventEmitter2,
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => this.startTick(), POLL_INTERVAL_MS);
  }

  /** Keeps tickPromise pointing at the round actually running (a poll landing mid-round must not replace it). */
  private startTick(): void {
    if (!this.ticking) this.tickPromise = this.tick();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    if (this.followUp) clearTimeout(this.followUp);
    if (this.tickPromise) await this.tickPromise;
  }

  private async tick(): Promise<void> {
    // Guards against a tick still running (e.g. a slow tenant list, or
    // many tenants) when the next interval fires — ticks run
    // sequentially, never overlapping.
    if (this.ticking) return;
    this.ticking = true;
    let backlog = false;
    try {
      const tenants = await this.prisma.tenant.findMany({ select: { schemaName: true } });
      for (const tenant of tenants) {
        try {
          if (await this.processTenant(tenant.schemaName)) backlog = true;
        } catch (err) {
          this.logger.error(
            `Outbox dispatch failed for tenant schema "${tenant.schemaName}": ` +
              (err instanceof Error ? err.message : String(err)),
          );
          reportError(err, { schema: tenant.schemaName, tags: { source: 'outbox' } });
        }
      }
    } catch (err) {
      this.logger.error(
        `Failed to list tenants for outbox dispatch: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      this.ticking = false;
    }
    // Only while polling (onModuleInit ran) — a tick called on its own (tests) does one round.
    if (backlog && this.timer && !this.stopped) {
      this.followUp = setTimeout(() => {
        this.followUp = null;
        this.startTick();
      }, 0);
    }
  }

  /** Dispatches the tenant's due events within its budget; true when it stopped with events still waiting. */
  private async processTenant(schemaName: string): Promise<boolean> {
    const db = this.connections.getClient(schemaName);
    const started = Date.now();
    for (;;) {
      const claimed = await this.repository.claimPending(db, BATCH_SIZE);
      await this.dispatchBatch(db, schemaName, claimed);
      if (claimed.length < BATCH_SIZE) return false;
      if (Date.now() - started >= TENANT_BUDGET_MS) return true;
    }
  }

  private async dispatchBatch(
    db: ReturnType<TenantConnectionManager['getClient']>,
    schemaName: string,
    claimed: Awaited<ReturnType<OutboxEventRepository['claimPending']>>,
  ): Promise<void> {
    for (const event of claimed) {
      try {
        const payload = event.payload as unknown as DomainEventPayload & { occurredAt: string };
        // outboxEventId: lets a listener stay idempotent per event (webhook deliveries, storefront plan §4.5).
        const revived: DomainEventPayload = { ...payload, occurredAt: new Date(payload.occurredAt), outboxEventId: event.id };
        // A listener gated by a feature that is off for this tenant returns without doing
        // anything and the row is still marked processed — by design, see the decision note in
        // shared/events/outbox-feature-gate.ts (the Modules toggle guards against losing postings).
        await this.emitter.emitAsync(event.eventType, revived);
        await this.repository.markProcessed(db, event.id);
      } catch (err) {
        const message = describeError(err);
        this.logger.error(
          `Outbox event "${event.id}" (${event.eventType}, tenant "${schemaName}") failed on attempt ` +
            `${event.attempts + 1}: ${message}`,
        );
        await this.repository.markFailedAttempt(db, event.id, message, MAX_ATTEMPTS);
        // Only once the event gives up: a retry that later succeeds is not an alert.
        if (event.attempts + 1 >= MAX_ATTEMPTS) {
          reportError(err, { schema: schemaName, tags: { source: 'outbox', event_type: event.eventType }, extra: { eventId: event.id } });
        }
      }
    }
  }
}

/**
 * What the "background operations" screen shows: the Arabic message for a
 * coded domain error (e.g. "insufficient stock for X"), with its code, else
 * the raw message.
 */
function describeError(err: unknown): string {
  if (err instanceof DomainError && err.code !== LEGACY_ERROR_CODE) {
    return `${formatArMessage(err.code, err.params)} [${err.code}]`;
  }
  return err instanceof Error ? err.message : String(err);
}
