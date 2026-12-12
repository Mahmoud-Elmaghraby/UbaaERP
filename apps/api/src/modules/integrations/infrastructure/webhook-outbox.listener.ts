import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { IntegrationWebhookEventType } from '@erp-platform/contracts';
import type { DomainEventPayload } from '../../../shared/events/domain-event';
import { OnOutboxEvent } from '../../../shared/events/on-outbox-event.decorator';
import { FEATURE_KEYS } from '../../../shared/plans/feature-catalog';
import { TenantConnectionManager } from '../../../shared/tenancy/tenant-connection-manager';
import { IntegrationOrdersService } from '../application/integration-orders.service';

/**
 * Turns order events into webhook deliveries (storefront plan §4.5). Never calls HTTP: it only inserts
 * webhook_deliveries rows, idempotent on (subscription, outbox event id), so the outbox may re-run it safely
 * and a dead URL can never make the outbox retry another module's listener (Accounting's included). Only orders
 * that came from the storefront are sent. Gated by the 'storefront' module.
 */
@Injectable()
export class WebhookOutboxListener {
  constructor(
    private readonly connections: TenantConnectionManager,
    private readonly orders: IntegrationOrdersService,
  ) {}

  @OnOutboxEvent('sales.sales_order.confirmed', { requiresFeature: FEATURE_KEYS.STOREFRONT })
  onConfirmed(payload: DomainEventPayload): Promise<void> {
    return this.enqueue('sales.sales_order.confirmed', payload, payload.entityId);
  }

  @OnOutboxEvent('sales.sales_order.cancelled', { requiresFeature: FEATURE_KEYS.STOREFRONT })
  onCancelled(payload: DomainEventPayload): Promise<void> {
    return this.enqueue('sales.sales_order.cancelled', payload, payload.entityId);
  }

  @OnOutboxEvent('sales.delivery.confirmed', { requiresFeature: FEATURE_KEYS.STOREFRONT })
  onDelivered(payload: DomainEventPayload): Promise<void> {
    return this.enqueue('sales.delivery.confirmed', payload, payload.metadata?.salesOrderId);
  }

  @OnOutboxEvent('sales.sales_invoice.posted', { requiresFeature: FEATURE_KEYS.STOREFRONT })
  onInvoiced(payload: DomainEventPayload): Promise<void> {
    return this.enqueue('sales.sales_invoice.posted', payload, payload.metadata?.salesOrderId);
  }

  private async enqueue(type: IntegrationWebhookEventType, payload: DomainEventPayload, salesOrderId: unknown): Promise<void> {
    if (typeof salesOrderId !== 'string' || !payload.outboxEventId) return;
    const db = this.connections.getClient(payload.schema);
    const order = await this.orders.webhookOrder(db, salesOrderId);
    if (!order) return;
    const subscriptions = await db
      .selectFrom('webhook_subscriptions')
      .select('id')
      .where('is_active', '=', true)
      .where(sql<boolean>`(cardinality(event_types) = 0 OR ${type} = ANY(event_types))`)
      .execute();
    if (subscriptions.length === 0) return;
    const envelope = { eventId: payload.outboxEventId, type, occurredAt: payload.occurredAt.toISOString(), salesOrder: order };
    await db
      .insertInto('webhook_deliveries')
      .values(
        subscriptions.map((subscription) => ({
          id: randomUUID(),
          subscription_id: subscription.id,
          outbox_event_id: payload.outboxEventId!,
          event_type: type,
          payload: JSON.stringify(envelope),
        })),
      )
      .onConflict((oc) => oc.columns(['subscription_id', 'outbox_event_id']).doNothing())
      .execute();
  }
}
