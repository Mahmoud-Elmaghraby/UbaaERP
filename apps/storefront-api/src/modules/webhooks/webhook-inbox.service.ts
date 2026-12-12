import { Injectable, Logger } from '@nestjs/common';
import { sql } from 'kysely';
import { StorefrontConnectionManager } from '../../shared/tenancy/storefront-connection-manager';
import type { ResolvedTenant } from '../../shared/tenancy/tenant-resolver.service';
import type { WebhookEvent } from '../connectors/connector';
import { statusFromSource } from '../orders/domain/order-status';
import { applyOrderStatus } from '../orders/application/order-status.writer';

/**
 * Status events from the source (plan §4.5). Each event is stored once in webhook_inbox (unique event id — the source
 * retries until it gets a 2xx, so duplicates are normal) and then applied to its order. An event for an order whose
 * push answer has not been stored yet stays unprocessed and is applied by the worker's next pass.
 */
@Injectable()
export class WebhookInboxService {
  private readonly logger = new Logger(WebhookInboxService.name);

  constructor(private readonly connections: StorefrontConnectionManager) {}

  async receive(tenant: ResolvedTenant, event: WebhookEvent): Promise<{ duplicate: boolean }> {
    const db = this.connections.getClient(tenant.schemaName);
    const inserted = await db
      .insertInto('webhook_inbox')
      .values({ event_id: event.eventId, type: event.type, payload: JSON.stringify({ event: normalised(event), raw: event.payload }), processed_at: null, error: null })
      .onConflict((oc) => oc.column('event_id').doNothing())
      .returning('id')
      .executeTakeFirst();
    if (!inserted) return { duplicate: true };
    await this.process(tenant, inserted.id, event);
    return { duplicate: false };
  }

  /** Re-applies stored events that could not be applied yet (oldest first). */
  async processPending(tenant: ResolvedTenant): Promise<number> {
    const db = this.connections.getClient(tenant.schemaName);
    const rows = await db.selectFrom('webhook_inbox').select(['id', 'payload']).where('processed_at', 'is', null).orderBy('received_at').limit(100).execute();
    let applied = 0;
    for (const r of rows) {
      const stored = (r.payload as { event: StoredEvent }).event;
      if (await this.process(tenant, r.id, stored)) applied++;
    }
    return applied;
  }

  private async process(tenant: ResolvedTenant, inboxId: string, event: StoredEvent): Promise<boolean> {
    const db = this.connections.getClient(tenant.schemaName);
    const order = await db.selectFrom('orders').select('id').where('source_order_id', '=', event.order.sourceOrderId).executeTakeFirst();
    if (!order) {
      await db.updateTable('webhook_inbox').set({ error: 'order_not_found' }).where('id', '=', inboxId).execute();
      return false;
    }
    try {
      await applyOrderStatus(db, order.id, statusFromSource(event.order.state, event.order.invoiced), 'source', event.type);
      await db.updateTable('webhook_inbox').set({ processed_at: sql<Date>`now()`, error: null }).where('id', '=', inboxId).execute();
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`[webhook] ${tenant.slug} ${event.eventId}: ${message}`);
      await db.updateTable('webhook_inbox').set({ error: message.slice(0, 1000) }).where('id', '=', inboxId).execute();
      return false;
    }
  }
}

/** What is kept of a verified event, so the worker can re-apply it without the source's signature. */
type StoredEvent = Pick<WebhookEvent, 'eventId' | 'type' | 'order'>;
const normalised = (e: WebhookEvent): StoredEvent => ({ eventId: e.eventId, type: e.type, order: e.order });
