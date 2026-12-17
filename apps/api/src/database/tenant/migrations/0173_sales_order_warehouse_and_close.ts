import { sql } from 'kysely';
import type { TenantMigration } from '../migration.types';

/**
 * Stock reservation on sales orders (gaps #93 / #35) and closing what is left of an order (gap #90), 2026-12-17 —
 * design agreed with the owner (docs/handover/07-decisions-log.md).
 *  - sales_orders.warehouse_id: the warehouse the order is promised from (filled from the branch's warehouse when the
 *    order is created; the delivery takes it by default). A confirmed order reserves what is left to deliver of it in
 *    that warehouse — computed from the order's lines and its confirmed deliveries, never stored, so it can't drift.
 *  - closed_at / closed_by_user_id / close_reason: «close the rest» — what is not delivered yet is no longer owed, the
 *    reservation and the credit exposure drop it, no more deliveries. The status keeps telling what was delivered.
 */
const migration: TenantMigration = {
  name: '0173_sales_order_warehouse_and_close',
  async up(db) {
    await sql`
      ALTER TABLE sales_orders
        ADD COLUMN warehouse_id UUID REFERENCES warehouses (id),
        ADD COLUMN closed_at TIMESTAMPTZ,
        ADD COLUMN closed_by_user_id UUID REFERENCES users (id) ON DELETE SET NULL,
        ADD COLUMN close_reason TEXT CHECK (close_reason IS NULL OR length(close_reason) <= 500)
    `.execute(db);
    // The reservation reads open orders of one warehouse.
    await sql`
      CREATE INDEX sales_orders_open_by_warehouse_idx ON sales_orders (warehouse_id)
      WHERE status IN ('confirmed', 'partially_delivered') AND closed_at IS NULL
    `.execute(db);
  },
};

export default migration;
