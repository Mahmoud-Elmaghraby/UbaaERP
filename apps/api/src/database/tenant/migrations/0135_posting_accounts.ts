import { sql } from 'kysely';
import type { TenantMigration } from '../migration.types';

/**
 * Posting accounts by category / customer group, gross discounts and settlement discounts
 * (gap audit 2026-11-20, "posting-accounts" group):
 *
 * 1. product_categories.revenue_account_id / cogs_account_id / inventory_account_id — a variant's
 *    sales revenue, cost of sales and stock value post to its product's category's account
 *    (walking up parent_id until one is set), else the accounting-settings default.
 * 2. accounting_settings.show_discounts_gross (default FALSE = unchanged, net revenue) and
 *    sales_discount_account_id ("خصم مسموح به"): with the switch on, a sales invoice posts revenue
 *    before discounts and debits the discount account with them; credit notes mirror it.
 * 3. Settlement (early-payment) discount on a customer receipt: payment_allocations
 *    .settlement_discount_amount is the part of an allocation that is a discount, not cash
 *    (allocated_amount = cash + discount, so every "paid on this invoice" sum stays right);
 *    payments_received.settlement_discount_amount is their total. Both in the receipt's currency.
 * 4. customer_groups (name, receivable_account_id, is_active) and customers.customer_group_id:
 *    a customer's receivable posts to its group's account, else the default.
 */
const migration: TenantMigration = {
  name: '0135_posting_accounts',
  up: async (db) => {
    await sql`
      ALTER TABLE product_categories
        ADD COLUMN revenue_account_id UUID REFERENCES chart_of_accounts(id) ON DELETE RESTRICT,
        ADD COLUMN cogs_account_id UUID REFERENCES chart_of_accounts(id) ON DELETE RESTRICT,
        ADD COLUMN inventory_account_id UUID REFERENCES chart_of_accounts(id) ON DELETE RESTRICT
    `.execute(db);

    await sql`
      ALTER TABLE accounting_settings
        ADD COLUMN show_discounts_gross BOOLEAN NOT NULL DEFAULT FALSE,
        ADD COLUMN sales_discount_account_id UUID REFERENCES chart_of_accounts(id) ON DELETE SET NULL
    `.execute(db);

    await sql`
      ALTER TABLE payments_received
        ADD COLUMN settlement_discount_amount BIGINT NOT NULL DEFAULT 0
    `.execute(db);
    await sql`
      ALTER TABLE payment_allocations
        ADD COLUMN settlement_discount_amount BIGINT NOT NULL DEFAULT 0
    `.execute(db);
    await sql`
      ALTER TABLE payment_allocations
        ADD CONSTRAINT payment_allocations_settlement_discount_range
        CHECK (settlement_discount_amount >= 0 AND settlement_discount_amount <= allocated_amount_amount)
    `.execute(db);

    await sql`
      CREATE TABLE customer_groups (
        id UUID PRIMARY KEY,
        name VARCHAR(120) NOT NULL,
        receivable_account_id UUID REFERENCES chart_of_accounts(id) ON DELETE RESTRICT,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `.execute(db);
    await sql`CREATE UNIQUE INDEX customer_groups_name_unique ON customer_groups (lower(name))`.execute(db);
    await sql`
      ALTER TABLE customers
        ADD COLUMN customer_group_id UUID REFERENCES customer_groups(id) ON DELETE RESTRICT
    `.execute(db);
    await sql`CREATE INDEX customers_customer_group_id_idx ON customers (customer_group_id)`.execute(db);
  },
};

export default migration;
