import { Injectable, Logger } from '@nestjs/common';
import type { SfPanelOrderDto } from '@erp-platform/contracts';
import { Money } from '@erp-platform/shared-kernel';
import { sql } from 'kysely';
import { AppError } from '../../../shared/errors/app-error';
import { StorefrontConnectionManager } from '../../../shared/tenancy/storefront-connection-manager';
import type { ResolvedTenant } from '../../../shared/tenancy/tenant-resolver.service';
import { toMoneyDto } from '../../catalog/application/catalog-read.service';
import { ConnectorError, type OutboundOrder } from '../../connectors/connector';
import { ConnectorRegistry } from '../../connectors/connector-registry';
import { MAX_PUSH_ATTEMPTS, pushBackoffMs } from '../domain/order-status';
import { applyOrderStatus } from './order-status.writer';

/** How long a claimed order stays invisible to other workers while its push is in flight. */
const CLAIM_LEASE_SECONDS = 120;

/**
 * Takes submitted orders into the source (plan §2.4) — no message queue: orders.push_state is the queue. A batch is
 * claimed with FOR UPDATE SKIP LOCKED and a short lease (next_push_at moved ahead) so two workers never push the same
 * order and no transaction stays open during the HTTP call. The source is called with the order id as its
 * idempotency key, so a push retried after a lost answer finds the first sales order instead of creating another.
 */
@Injectable()
export class OrderPushService {
  private readonly logger = new Logger(OrderPushService.name);

  constructor(
    private readonly connections: StorefrontConnectionManager,
    private readonly connectors: ConnectorRegistry,
  ) {}

  async pushDue(tenant: ResolvedTenant, batch = 20): Promise<{ sent: number; retried: number; failed: number }> {
    const db = this.connections.getClient(tenant.schemaName);
    const connector = await this.connectors.forTenant(tenant);
    const claimed = await sql<{ id: string; number: string; notes: string | null; push_attempts: number; source_customer_id: string; branch_source_id: string }>`
      UPDATE orders o SET next_push_at = now() + make_interval(secs => ${CLAIM_LEASE_SECONDS}), push_attempts = o.push_attempts + 1
      FROM customers c, branches b
      WHERE o.id IN (
        SELECT id FROM orders WHERE push_state = 'pending' AND next_push_at <= now()
        ORDER BY next_push_at LIMIT ${batch} FOR UPDATE SKIP LOCKED
      )
        AND c.id = o.customer_id AND b.id = o.branch_id
      RETURNING o.id, o.number, o.notes, o.push_attempts, c.source_customer_id, b.source_id AS branch_source_id
    `.execute(db);

    const result = { sent: 0, retried: 0, failed: 0 };
    for (const o of claimed.rows) {
      const lines = await db
        .selectFrom('order_lines as l')
        .innerJoin('catalog_variants as v', 'v.id', 'l.variant_id')
        .innerJoin('catalog_units as u', 'u.id', 'l.unit_id')
        .select(['v.source_id as variant_source_id', 'u.source_unit_id', 'l.quantity', 'l.note'])
        .where('l.order_id', '=', o.id)
        .orderBy('l.line_no')
        .execute();
      const outbound: OutboundOrder = {
        number: o.number,
        sourceCustomerId: o.source_customer_id,
        branchSourceId: o.branch_source_id,
        notes: o.notes,
        lines: lines.map((l) => ({ variantSourceId: l.variant_source_id, sourceUnitId: l.source_unit_id, quantity: l.quantity, note: l.note })),
      };
      try {
        const placed = await connector.placeOrder(outbound, o.id);
        await db
          .updateTable('orders')
          .set({ push_state: 'sent', source_order_id: placed.sourceOrderId, source_order_number: placed.number, last_push_error: null, updated_at: sql<Date>`now()` })
          .where('id', '=', o.id)
          .execute();
        await applyOrderStatus(db, o.id, 'received', 'system');
        result.sent++;
      } catch (err) {
        const retryable = !(err instanceof ConnectorError) || err.retryable;
        const message = err instanceof Error ? err.message : String(err);
        const giveUp = !retryable || o.push_attempts >= MAX_PUSH_ATTEMPTS;
        await db
          .updateTable('orders')
          .set({
            push_state: giveUp ? 'failed' : 'pending',
            last_push_error: message.slice(0, 1000),
            next_push_at: new Date(Date.now() + pushBackoffMs(o.push_attempts)),
            updated_at: sql<Date>`now()`,
          })
          .where('id', '=', o.id)
          .execute();
        if (giveUp) {
          // Staff see it in the panel's orders list and can retry it there.
          this.logger.error(`[push] ${tenant.slug} order ${o.number} failed after ${o.push_attempts} attempt(s): ${message}`);
          result.failed++;
        } else {
          result.retried++;
        }
      }
    }
    return result;
  }

  async list(tenant: ResolvedTenant, pushState?: 'pending' | 'sent' | 'failed'): Promise<SfPanelOrderDto[]> {
    let q = this.connections
      .getClient(tenant.schemaName)
      .selectFrom('orders as o')
      .innerJoin('customers as c', 'c.id', 'o.customer_id')
      .select(['o.id', 'o.number', 'o.customer_id', 'c.name', 'o.status', 'o.push_state', 'o.push_attempts', 'o.last_push_error', 'o.source_order_number', 'o.total_minor', 'o.currency', 'o.created_at'])
      .orderBy('o.created_at', 'desc')
      .limit(200);
    if (pushState) q = q.where('o.push_state', '=', pushState);
    return (await q.execute()).map((r) => ({
      id: r.id,
      number: r.number,
      customerId: r.customer_id,
      customerName: r.name,
      status: r.status,
      pushState: r.push_state,
      pushAttempts: r.push_attempts,
      lastPushError: r.last_push_error,
      sourceOrderNumber: r.source_order_number,
      total: toMoneyDto(Money.fromMinorUnits(BigInt(r.total_minor), r.currency.trim())),
      createdAt: r.created_at,
    }));
  }

  /** Staff send a failed order through again, starting a fresh round of attempts. */
  async retry(tenant: ResolvedTenant, orderId: string): Promise<void> {
    const res = await this.connections
      .getClient(tenant.schemaName)
      .updateTable('orders')
      .set({ push_state: 'pending', push_attempts: 0, next_push_at: sql<Date>`now()`, updated_at: sql<Date>`now()` })
      .where('id', '=', orderId)
      .where('push_state', '=', 'failed')
      .executeTakeFirst();
    if (res.numUpdatedRows !== 1n) throw new AppError(409, 'not_failed');
  }
}
