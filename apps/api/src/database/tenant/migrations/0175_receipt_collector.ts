import { sql } from 'kysely';
import type { TenantMigration } from '../migration.types';

/**
 * Who collected a receipt (gap #95, 2026-12-17):
 *  - payments_received.collected_by_rep_id: the rep who took the money — by default the customer's rep, or the rep
 *    who records it; the accountant may change it. The collections-per-rep report and the rep's own receipts read it.
 *    Commissions on collections still go to the invoice's rep (the seller), unchanged.
 * Existing receipts take their customer's rep.
 */
const migration: TenantMigration = {
  name: '0175_receipt_collector',
  async up(db) {
    await sql`
      ALTER TABLE payments_received
        ADD COLUMN collected_by_rep_id UUID REFERENCES sales_reps(id) ON DELETE SET NULL
    `.execute(db);
    await sql`CREATE INDEX payments_received_collector_idx ON payments_received (collected_by_rep_id)`.execute(db);
    await sql`
      UPDATE payments_received p SET collected_by_rep_id = c.sales_rep_id
      FROM customers c WHERE c.id = p.customer_id AND c.sales_rep_id IS NOT NULL
    `.execute(db);
  },
};

export default migration;
