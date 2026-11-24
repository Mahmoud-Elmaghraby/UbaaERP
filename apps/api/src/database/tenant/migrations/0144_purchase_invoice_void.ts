import { sql } from 'kysely';
import type { TenantMigration } from '../migration.types';

/**
 * Gap #69 — cancelling a posted purchase invoice (إلغاء فاتورة شراء مرحّلة). Like Wafeq, it is not
 * deleted nor reset: cancelling it confirms a full purchase return of the goods it brought in, whose
 * debit note cancels what we owe (the existing, tested return → debit note path reverses stock,
 * inventory value, payables and input VAT). The invoice stays 'posted' (its debit note nets it to
 * zero) and records when, why and by whom it was cancelled.
 */
const migration: TenantMigration = {
  name: '0144_purchase_invoice_void',
  async up(db) {
    await sql`
      ALTER TABLE purchase_invoices
        ADD COLUMN void_date DATE,
        ADD COLUMN void_reason TEXT,
        ADD COLUMN voided_at TIMESTAMPTZ,
        ADD COLUMN voided_by UUID
    `.execute(db);
  },
};

export default migration;
