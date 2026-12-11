import { sql } from 'kysely';
import type { TenantMigration } from '../migration.types';

/**
 * Landed costs linked to the freight / customs bill and voidable (accounting review 2026-12-09, A2).
 *
 * - landed_costs.source_purchase_invoice_line_id — the posted bill line (a service line of the shipper's / customs
 *   purchase invoice) the cost comes from. Accounting then credits the very account that line was debited to, so
 *   the bill and the landed cost always net out (before, the cost credited the clearing account, else 55, and only
 *   netted if the user happened to book the bill there). Linked costs never exceed the line's net.
 * - landed_costs.voided_at / voided_by / void_date / void_reason — a void reverses the value: the part still in
 *   stock comes off the stock value, the rest (sold since, or expensed at the time) back out of cost of goods sold.
 * - landed_cost_allocations.on_hand_at_apply — the quantity on hand when the cost was spread, so a void knows how
 *   much of it has been sold since (null on rows from before: treated as what is on hand at the void).
 */
const migration: TenantMigration = {
  name: '0169_landed_cost_bill_link_and_void',
  async up(db) {
    await sql`
      ALTER TABLE landed_costs
        ADD COLUMN source_purchase_invoice_line_id UUID REFERENCES purchase_invoice_lines (id) ON DELETE RESTRICT,
        ADD COLUMN voided_at TIMESTAMPTZ,
        ADD COLUMN voided_by UUID,
        ADD COLUMN void_date DATE,
        ADD COLUMN void_reason TEXT
    `.execute(db);
    await sql`
      CREATE INDEX landed_costs_source_line_idx ON landed_costs (source_purchase_invoice_line_id)
        WHERE source_purchase_invoice_line_id IS NOT NULL
    `.execute(db);
    await sql`ALTER TABLE landed_cost_allocations ADD COLUMN on_hand_at_apply NUMERIC(18, 4)`.execute(db);
  },
};

export default migration;
