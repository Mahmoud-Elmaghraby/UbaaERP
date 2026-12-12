import { Inject, Injectable, Logger } from '@nestjs/common';
import type { SfOrderStatus } from '@erp-platform/contracts';
import { sql, type Kysely } from 'kysely';
import type { StorefrontTenantDatabase } from '../../../database/tenant/kysely-client';
import { StorefrontConnectionManager } from '../../../shared/tenancy/storefront-connection-manager';
import type { ResolvedTenant } from '../../../shared/tenancy/tenant-resolver.service';
import { chunk, EXPO_RECEIPTS_LIMIT, EXPO_SEND_LIMIT, isDeadToken, ORDER_STATUS_CHANNEL, type ExpoMessage } from '../domain/expo-push';
import { MAX_NOTIFY_ATTEMPTS, NOTIFICATION_MAX_AGE_MS, notifyBackoffMs, orderStatusMessage } from '../domain/order-status-message';
import { PUSH_SENDER, type PushSender } from '../infrastructure/expo-push.client';

type Db = Kysely<StorefrontTenantDatabase>;

/** How long a claimed row stays invisible to other workers while it is being sent. */
const CLAIM_LEASE_SECONDS = 60;
/** Expo has receipts ready within ~15 minutes and keeps them for a day. */
const RECEIPT_AFTER_MS = 15 * 60_000;
const RECEIPT_KEEP_MS = 24 * 60 * 60_000;

type Outcome = 'sent' | 'retried' | 'failed' | 'skipped';

/**
 * Sends queued order-status notifications to every phone the customer is signed in on (tier A3). Rows are claimed
 * with FOR UPDATE SKIP LOCKED and a short lease, so no transaction stays open during the HTTP call and two workers
 * never send the same row. A whole-request failure is retried with back-off; a device Expo says is gone loses its
 * token. A notification too old to be useful is dropped rather than sent late.
 */
@Injectable()
export class NotificationDispatchService {
  private readonly logger = new Logger(NotificationDispatchService.name);

  constructor(
    private readonly connections: StorefrontConnectionManager,
    @Inject(PUSH_SENDER) private readonly sender: PushSender,
  ) {}

  async dispatchDue(tenant: ResolvedTenant, batch = 50): Promise<Record<Outcome, number>> {
    const db = this.connections.getClient(tenant.schemaName);
    const claimed = await sql<{ id: string; customer_id: string; order_id: string; status: SfOrderStatus; attempts: number; created_at: Date; number: string }>`
      UPDATE notification_outbox n SET next_attempt_at = now() + make_interval(secs => ${CLAIM_LEASE_SECONDS}), attempts = n.attempts + 1
      FROM orders o
      WHERE n.id IN (
        SELECT id FROM notification_outbox WHERE state = 'pending' AND next_attempt_at <= now()
        ORDER BY next_attempt_at LIMIT ${batch} FOR UPDATE SKIP LOCKED
      )
        AND o.id = n.order_id
      RETURNING n.id, n.customer_id, n.order_id, n.status, n.attempts, n.created_at, o.number
    `.execute(db);

    const result: Record<Outcome, number> = { sent: 0, retried: 0, failed: 0, skipped: 0 };
    for (const row of claimed.rows) {
      result[await this.sendOne(db, tenant, row)]++;
    }
    return result;
  }

  private async sendOne(
    db: Db,
    tenant: ResolvedTenant,
    row: { id: string; customer_id: string; order_id: string; status: SfOrderStatus; attempts: number; created_at: Date; number: string },
  ): Promise<Outcome> {
    if (Date.now() - row.created_at.getTime() > NOTIFICATION_MAX_AGE_MS) return this.finish(db, row.id, 'skipped', 'expired');
    if (row.status === 'submitted') return this.finish(db, row.id, 'skipped', 'not_notified');

    const tokens = await this.liveTokens(db, row.customer_id);
    if (tokens.length === 0) return this.finish(db, row.id, 'skipped', 'no_device');

    const { title, body } = orderStatusMessage(row.number, row.status);
    const messages: ExpoMessage[] = tokens.map((to) => ({
      to,
      title,
      body,
      data: { type: 'order_status', orderId: row.order_id, status: row.status },
      sound: 'default',
      priority: 'high',
      channelId: ORDER_STATUS_CHANNEL,
      ttl: Math.floor(NOTIFICATION_MAX_AGE_MS / 1000),
    }));

    try {
      let delivered = 0;
      const errors: string[] = [];
      for (const part of chunk(messages, EXPO_SEND_LIMIT)) {
        const tickets = await this.sender.send(part);
        const dead: string[] = [];
        const ok: { ticket_id: string; push_token: string }[] = [];
        tickets.forEach((t, i) => {
          if (t.status === 'ok') ok.push({ ticket_id: t.id, push_token: part[i].to });
          else if (isDeadToken(t)) dead.push(part[i].to);
          else errors.push(t.details?.error ?? t.message);
        });
        delivered += ok.length;
        if (ok.length) await db.insertInto('push_tickets').values(ok).onConflict((oc) => oc.column('ticket_id').doNothing()).execute();
        await this.dropTokens(db, dead);
      }
      if (delivered > 0) return this.finish(db, row.id, 'sent', errors.length ? errors.join('; ').slice(0, 1000) : null);
      if (errors.length === 0) return this.finish(db, row.id, 'skipped', 'no_device'); // every device was gone
      throw new Error(errors.join('; '));
    } catch (err) {
      const message = (err instanceof Error ? err.message : String(err)).slice(0, 1000);
      if (row.attempts >= MAX_NOTIFY_ATTEMPTS) {
        this.logger.warn(`[notify] ${tenant.slug} order ${row.number} (${row.status}) gave up after ${row.attempts} attempt(s): ${message}`);
        return this.finish(db, row.id, 'failed', message);
      }
      await db
        .updateTable('notification_outbox')
        .set({ last_error: message, next_attempt_at: new Date(Date.now() + notifyBackoffMs(row.attempts)) })
        .where('id', '=', row.id)
        .execute();
      return 'retried';
    }
  }

  /** Reads Expo's receipts for tickets old enough to have one; drops tokens of devices that are gone. */
  async checkReceipts(tenant: ResolvedTenant, now = new Date()): Promise<{ checked: number; dropped: number }> {
    const db = this.connections.getClient(tenant.schemaName);
    const due = await db
      .selectFrom('push_tickets')
      .select(['ticket_id', 'push_token'])
      .where('created_at', '<=', new Date(now.getTime() - RECEIPT_AFTER_MS))
      .orderBy('created_at')
      .limit(EXPO_RECEIPTS_LIMIT)
      .execute();
    let dropped = 0;
    if (due.length) {
      const receipts = await this.sender.receipts(due.map((t) => t.ticket_id));
      const dead = due.filter((t) => receipts[t.ticket_id] && isDeadToken(receipts[t.ticket_id])).map((t) => t.push_token);
      dropped = await this.dropTokens(db, [...new Set(dead)]);
      const answered = due.filter((t) => receipts[t.ticket_id]).map((t) => t.ticket_id);
      if (answered.length) await db.deleteFrom('push_tickets').where('ticket_id', 'in', answered).execute();
    }
    // Expo forgets receipts after a day: nothing left to learn from older tickets.
    await db.deleteFrom('push_tickets').where('created_at', '<', new Date(now.getTime() - RECEIPT_KEEP_MS)).execute();
    return { checked: due.length, dropped };
  }

  /** One token per signed-in, unexpired session of the customer. */
  private async liveTokens(db: Db, customerId: string): Promise<string[]> {
    const rows = await db
      .selectFrom('customer_sessions')
      .select('push_token')
      .distinct()
      .where('customer_id', '=', customerId)
      .where('push_token', 'is not', null)
      .where('revoked_at', 'is', null)
      .where('expires_at', '>', sql<Date>`now()`)
      .execute();
    return rows.map((r) => r.push_token!);
  }

  private async dropTokens(db: Db, tokens: string[]): Promise<number> {
    if (tokens.length === 0) return 0;
    const res = await db.updateTable('customer_sessions').set({ push_token: null }).where('push_token', 'in', tokens).executeTakeFirst();
    return Number(res.numUpdatedRows);
  }

  private async finish(db: Db, id: string, state: 'sent' | 'failed' | 'skipped', note: string | null): Promise<Outcome> {
    await db.updateTable('notification_outbox').set({ state, last_error: note, done_at: sql<Date>`now()` }).where('id', '=', id).execute();
    return state;
  }
}
