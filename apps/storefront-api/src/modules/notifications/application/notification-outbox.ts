import type { SfOrderStatus } from '@erp-platform/contracts';
import type { Kysely, Transaction } from 'kysely';
import type { StorefrontTenantDatabase } from '../../../database/tenant/kysely-client';
import { notifies } from '../domain/order-status-message';

/**
 * Queues "your order moved" for the customer. Call it inside the transaction that changes the status, so the
 * notification exists exactly when the change does; the notifications worker sends it.
 */
export async function enqueueOrderStatusNotification(
  trx: Transaction<StorefrontTenantDatabase> | Kysely<StorefrontTenantDatabase>,
  orderId: string,
  status: SfOrderStatus,
): Promise<void> {
  if (!notifies(status)) return;
  const order = await trx.selectFrom('orders').select('customer_id').where('id', '=', orderId).executeTakeFirstOrThrow();
  await trx.insertInto('notification_outbox').values({ customer_id: order.customer_id, order_id: orderId, status }).execute();
}
