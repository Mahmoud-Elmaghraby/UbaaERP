import { sql } from 'kysely';
import type { TenantMigration } from '../migration.types';

/**
 * Indexes for the rest of the server-paged lists (pre-go-live gap #59, phase 3): each document list's newest-first
 * order, the cheque portfolio's due-date order, and the by-name order of customers / suppliers / products. The
 * branch, rep and party filters ride on the existing foreign-key and 0149 indexes.
 */
const INDEXES: [string, string][] = [
  ['quotations_created_at_idx', 'quotations (created_at DESC)'],
  ['sales_orders_created_at_idx', 'sales_orders (created_at DESC)'],
  ['deliveries_created_at_idx', 'deliveries (created_at DESC)'],
  ['sales_returns_created_at_idx', 'sales_returns (created_at DESC)'],
  ['sales_credit_notes_created_at_idx', 'sales_credit_notes (created_at DESC)'],
  ['financial_credit_notes_created_at_idx', 'financial_credit_notes (created_at DESC)'],
  ['payments_received_cheque_due_idx', 'payments_received (cheque_due_date) WHERE cheque_status IS NOT NULL'],
  ['customers_name_idx', 'customers (name)'],
  ['purchase_requisitions_created_at_idx', 'purchase_requisitions (created_at DESC)'],
  ['request_for_quotations_created_at_idx', 'request_for_quotations (created_at DESC)'],
  ['purchase_orders_created_at_idx', 'purchase_orders (created_at DESC)'],
  ['goods_receipts_created_at_idx', 'goods_receipts (created_at DESC)'],
  ['purchase_returns_created_at_idx', 'purchase_returns (created_at DESC)'],
  ['purchase_debit_notes_created_at_idx', 'purchase_debit_notes (created_at DESC)'],
  ['supplier_payments_created_at_idx', 'supplier_payments (created_at DESC)'],
  ['supplier_payments_cheque_due_idx', 'supplier_payments (cheque_due_date) WHERE cheque_status IS NOT NULL'],
  ['suppliers_name_idx', 'suppliers (name)'],
  ['products_name_idx', 'products (name)'],
];

const migration: TenantMigration = {
  name: '0150_more_list_indexes',
  async up(db) {
    for (const [name, target] of INDEXES) {
      await sql.raw(`CREATE INDEX IF NOT EXISTS ${name} ON ${target}`).execute(db);
    }
  },
};

export default migration;
