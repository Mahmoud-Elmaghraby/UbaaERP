import { sql } from 'kysely';
import type { TenantMigration } from '../migration.types';

/**
 * The expense account of a non-stock purchase line (accounting review 2026-12-09, A3). Before this every service /
 * utility / asset line of a purchase invoice went to the single purchase-expense mapping (55).
 *
 * - product_categories.purchase_expense_account_id — the category's account for its service items, inherited down
 *   the tree like the other category accounts (migration 0135); null = the parent's, else the accounting default.
 * - purchase_invoice_lines.expense_account_id — the account chosen on the line itself (a service item only); it wins
 *   over the category's. A purchase debit note reverses the same account.
 */
const migration: TenantMigration = {
  name: '0168_purchase_expense_accounts',
  async up(db) {
    await sql`
      ALTER TABLE product_categories
        ADD COLUMN purchase_expense_account_id UUID REFERENCES chart_of_accounts (id) ON DELETE SET NULL
    `.execute(db);
    await sql`
      ALTER TABLE purchase_invoice_lines
        ADD COLUMN expense_account_id UUID REFERENCES chart_of_accounts (id) ON DELETE SET NULL
    `.execute(db);
  },
};

export default migration;
