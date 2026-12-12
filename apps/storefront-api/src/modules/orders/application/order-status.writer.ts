import type { SfOrderStatus } from '@erp-platform/contracts';
import { sql, type Kysely } from 'kysely';
import type { StorefrontTenantDatabase } from '../../../database/tenant/kysely-client';
import { enqueueOrderStatusNotification } from '../../notifications/application/notification-outbox';
import { advance } from '../domain/order-status';

/**
 * Moves an order to a new status and writes the history row, in one transaction with the order row locked. Returns
 * the new status, or null when the move would go backwards (see `advance`). The customer's notification is queued in
 * the same transaction (tier A3).
 */
export async function applyOrderStatus(
  db: Kysely<StorefrontTenantDatabase>,
  orderId: string,
  incoming: SfOrderStatus,
  origin: 'source' | 'system' | 'staff',
  note: string | null = null,
): Promise<SfOrderStatus | null> {
  return db.transaction().execute(async (trx) => {
    const order = await trx.selectFrom('orders').select(['status']).where('id', '=', orderId).forUpdate().executeTakeFirstOrThrow();
    const next = advance(order.status, incoming);
    if (!next) return null;
    await trx.updateTable('orders').set({ status: next, updated_at: sql<Date>`now()` }).where('id', '=', orderId).execute();
    await trx.insertInto('order_status_history').values({ order_id: orderId, from_status: order.status, to_status: next, origin, note }).execute();
    await enqueueOrderStatusNotification(trx, orderId, next);
    return next;
  });
}
