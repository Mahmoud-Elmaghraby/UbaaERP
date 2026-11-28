import { sql } from 'kysely';
import type { TenantMigration } from '../migration.types';

/**
 * Indexes for server-paged document lists (pre-go-live gaps #59 / #83): the newest-first order, the document-date
 * and branch filters, the reps' own-records filter, and the return → credit-note link the invoice register follows.
 */
const INDEXES: [string, string][] = [
  ['sales_invoices_created_at_idx', 'sales_invoices (created_at DESC)'],
  ['sales_invoices_branch_idx', 'sales_invoices (branch_id)'],
  ['sales_invoices_invoice_date_idx', 'sales_invoices (invoice_date)'],
  ['sales_credit_notes_return_idx', 'sales_credit_notes (sales_return_id)'],
  ['customers_sales_rep_idx', 'customers (sales_rep_id) WHERE sales_rep_id IS NOT NULL'],
  ['purchase_invoices_created_at_idx', 'purchase_invoices (created_at DESC)'],
  ['purchase_invoices_branch_idx', 'purchase_invoices (branch_id)'],
  ['payments_received_created_at_idx', 'payments_received (created_at DESC)'],
  ['payments_received_customer_idx', 'payments_received (customer_id)'],
];

const migration: TenantMigration = {
  name: '0149_list_indexes',
  async up(db) {
    for (const [name, target] of INDEXES) {
      await sql.raw(`CREATE INDEX IF NOT EXISTS ${name} ON ${target}`).execute(db);
    }
  },
};

export default migration;
