import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { createHmac, randomUUID } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import { INTEGRATION_SIGNATURE_HEADER } from '@erp-platform/contracts';
import { PrismaService } from '../../../shared/database/prisma.service';
import type { TenantDatabase } from '../../../database/tenant/kysely-client';
import { SecretsEncryptionService } from '../../../shared/crypto/secrets-encryption.service';
import { TenantConnectionManager } from '../../../shared/tenancy/tenant-connection-manager';

/** Back-off after attempt n (1-based): 30 s, 2 min, 10 min, 30 min, 1 h, then 3 h — 10 tries over about a day. */
const BACKOFF_SECONDS = [30, 120, 600, 1800, 3600, 10_800];
export const WEBHOOK_MAX_ATTEMPTS = 10;
const BATCH = 20;
const LEASE_SECONDS = 60;
const TIMEOUT_MS = 10_000;

/** `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">` — the receiver checks the time and the signature. */
export function signWebhook(secret: string, body: string, timestamp: number): string {
  const mac = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
  return `t=${timestamp},v1=${mac}`;
}

export function nextAttemptDelaySeconds(attempts: number): number {
  return BACKOFF_SECONDS[Math.min(attempts, BACKOFF_SECONDS.length) - 1] ?? BACKOFF_SECONDS[BACKOFF_SECONDS.length - 1]!;
}

/**
 * Posts webhook_deliveries rows (storefront plan §4.5). Separate from the outbox on purpose: its failures only
 * affect its own rows. Each row is leased (SKIP LOCKED) so two API instances never send the same row at once;
 * every try is recorded in webhook_delivery_attempts. Interval from WEBHOOK_SENDER_INTERVAL_MS (0 = off, tests
 * call sendDue directly).
 */
@Injectable()
export class WebhookSenderService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WebhookSenderService.name);
  private timer: ReturnType<typeof setInterval> | null = null;
  private running: Promise<void> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly connections: TenantConnectionManager,
    private readonly secrets: SecretsEncryptionService,
  ) {}

  onModuleInit(): void {
    const interval = Number(process.env.WEBHOOK_SENDER_INTERVAL_MS ?? 5000);
    if (interval > 0 && process.env.NODE_ENV !== 'test') {
      this.timer = setInterval(() => {
        if (!this.running) this.running = this.tick().finally(() => (this.running = null));
      }, interval);
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    if (this.running) await this.running;
  }

  private async tick(): Promise<void> {
    const tenants = await this.prisma.tenant.findMany({ select: { schemaName: true } });
    for (const tenant of tenants) {
      try {
        await this.sendDue(this.connections.getClient(tenant.schemaName));
      } catch (err) {
        this.logger.error(`Webhook sending failed for "${tenant.schemaName}": ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  /** Sends one batch of due deliveries for a tenant; returns how many were tried. */
  async sendDue(db: Kysely<TenantDatabase>, now = new Date()): Promise<number> {
    const hasTable = await sql<{ ok: boolean }>`SELECT to_regclass('webhook_deliveries') IS NOT NULL AS ok`.execute(db);
    if (!hasTable.rows[0]?.ok) return 0;
    const claimed = await sql<{ id: string }>`
      UPDATE webhook_deliveries d SET locked_until = ${now}::timestamptz + make_interval(secs => ${LEASE_SECONDS})
      WHERE d.id IN (
        SELECT id FROM webhook_deliveries
        WHERE status = 'pending' AND next_attempt_at <= ${now} AND (locked_until IS NULL OR locked_until < ${now})
        ORDER BY next_attempt_at LIMIT ${BATCH} FOR UPDATE SKIP LOCKED)
      RETURNING d.id`.execute(db);
    for (const { id } of claimed.rows) await this.sendOne(db, id, now);
    return claimed.rows.length;
  }

  /** Sends one delivery now (also "retry" from Settings › Integrations). */
  async sendOne(db: Kysely<TenantDatabase>, deliveryId: string, now = new Date()): Promise<void> {
    const row = await db
      .selectFrom('webhook_deliveries as d')
      .innerJoin('webhook_subscriptions as s', 's.id', 'd.subscription_id')
      .select(['d.id', 'd.payload', 'd.attempts', 'd.event_type', 's.url', 's.secret_encrypted', 's.is_active'])
      .where('d.id', '=', deliveryId)
      .executeTakeFirst();
    if (!row) return;
    const body = JSON.stringify(row.payload);
    const started = Date.now();
    let statusCode: number | null = null;
    let error: string | null = null;
    if (!row.is_active) {
      error = 'subscription inactive';
    } else {
      try {
        const signature = signWebhook(this.secrets.decrypt(row.secret_encrypted), body, Math.floor(now.getTime() / 1000));
        const response = await fetch(row.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', [INTEGRATION_SIGNATURE_HEADER]: signature, 'x-ubaa-event': row.event_type },
          body,
          signal: AbortSignal.timeout(TIMEOUT_MS),
          redirect: 'manual',
        });
        statusCode = response.status;
        if (response.status < 200 || response.status >= 300) error = `HTTP ${response.status}`;
      } catch (err) {
        error = err instanceof Error ? err.message : String(err);
      }
    }
    const attempts = row.attempts + 1;
    const delivered = error === null;
    const failed = !delivered && attempts >= WEBHOOK_MAX_ATTEMPTS;
    await db.transaction().execute(async (trx) => {
      await trx
        .insertInto('webhook_delivery_attempts')
        .values({ id: randomUUID(), delivery_id: row.id, status_code: statusCode, error: error?.slice(0, 1000) ?? null, duration_ms: Date.now() - started })
        .execute();
      await trx
        .updateTable('webhook_deliveries')
        .set({
          attempts,
          status: delivered ? 'delivered' : failed ? 'failed' : 'pending',
          last_status_code: statusCode,
          last_error: error?.slice(0, 1000) ?? null,
          delivered_at: delivered ? now : null,
          locked_until: null,
          next_attempt_at: delivered || failed ? now : new Date(now.getTime() + nextAttemptDelaySeconds(attempts) * 1000),
        })
        .where('id', '=', row.id)
        .execute();
    });
  }
}
