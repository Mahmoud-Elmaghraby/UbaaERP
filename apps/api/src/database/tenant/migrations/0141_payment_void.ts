import { sql } from 'kysely';
import type { TenantMigration } from '../migration.types';

/**
 * Gaps #87 / #69: a posted customer receipt or supplier payment can be voided (إلغاء سند).
 * Nothing is deleted: the document stays on record with status 'voided', its allocations stop
 * counting (every balance query reads posted payments only), and Accounting posts a mirror entry
 * dated on the void date. The void date, reason and who did it are kept on the row.
 */
const migration: TenantMigration = {
  name: '0141_payment_void',
  async up(db) {
    await sql`ALTER TABLE payments_received DROP CONSTRAINT IF EXISTS payments_received_status_check`.execute(db);
    await sql`
      ALTER TABLE payments_received
        ADD CONSTRAINT payments_received_status_check CHECK (status IN ('draft', 'posted', 'cancelled', 'bounced', 'voided')),
        ADD COLUMN void_date DATE,
        ADD COLUMN void_reason TEXT,
        ADD COLUMN voided_at TIMESTAMPTZ,
        ADD COLUMN voided_by UUID
    `.execute(db);
    await sql`ALTER TABLE supplier_payments DROP CONSTRAINT IF EXISTS supplier_payments_status_check`.execute(db);
    await sql`
      ALTER TABLE supplier_payments
        ADD CONSTRAINT supplier_payments_status_check CHECK (status IN ('draft', 'posted', 'cancelled', 'voided')),
        ADD COLUMN void_date DATE,
        ADD COLUMN void_reason TEXT,
        ADD COLUMN voided_at TIMESTAMPTZ,
        ADD COLUMN voided_by UUID
    `.execute(db);
    // A voided supplier payment gives its endorsed customer cheque back: the cheque can be endorsed again.
    await sql`DROP INDEX IF EXISTS supplier_payments_endorsed_cheque_key`.execute(db);
    await sql`
      CREATE UNIQUE INDEX supplier_payments_endorsed_cheque_key ON supplier_payments (endorsed_cheque_id)
       WHERE endorsed_cheque_id IS NOT NULL AND status NOT IN ('cancelled', 'voided')
    `.execute(db);
  },
};

export default migration;
