import { sql } from 'kysely';
import type { TenantMigration } from '../migration.types';

/**
 * Gaps #86 / #70 — the financial credit note (إشعار دائن مالي): an amount credited to a customer
 * after the sale with no goods coming back — a discount or rebate, a price difference, an
 * allowance for damaged / expired goods, a write-off. Same idea as Odoo's and Wafeq's credit note
 * built from scratch; the return-driven sales_credit_notes (0053) stay as they are.
 *
 *  - financial_credit_notes: draft → posted → voided (a mirror entry on the void date, like 0141),
 *    or draft → cancelled. Totals are stored at posting time (net, each tax kind, total).
 *  - financial_credit_note_lines: free description, the amount, its taxes (same snapshot as
 *    invoice lines, 0092), an optional item for analysis only (no stock moves) and cost centre.
 *  - financial_credit_note_allocations: what the note settles on the customer's posted invoices,
 *    like payment_allocations. Whatever is not allocated stays as the customer's credit balance.
 *
 * Posting: Dr sales returns & allowances (net, per line cost centre) + output VAT + table tax /
 * Cr receivables (total) + withholding receivable. No COGS, no stock.
 */
const migration: TenantMigration = {
  name: '0142_financial_credit_notes',
  async up(db) {
    await sql`
      CREATE TABLE financial_credit_notes (
        id UUID PRIMARY KEY,
        note_number TEXT NOT NULL UNIQUE,
        customer_id UUID NOT NULL REFERENCES customers (id) ON DELETE RESTRICT,
        branch_id UUID REFERENCES branches (id),
        status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'posted', 'cancelled', 'voided')),
        note_date DATE NOT NULL,
        reason TEXT NOT NULL CHECK (reason IN ('discount', 'price_difference', 'damaged_goods', 'write_off', 'other')),
        sales_invoice_id UUID REFERENCES sales_invoices (id) ON DELETE RESTRICT,
        currency TEXT NOT NULL,
        prices_include_tax BOOLEAN NOT NULL DEFAULT FALSE,
        net_amount BIGINT NOT NULL DEFAULT 0,
        vat_amount BIGINT NOT NULL DEFAULT 0,
        table_tax_amount BIGINT NOT NULL DEFAULT 0,
        withholding_amount BIGINT NOT NULL DEFAULT 0,
        total_amount BIGINT NOT NULL DEFAULT 0,
        reference TEXT,
        notes TEXT,
        custom_fields JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_by_user_id UUID REFERENCES users (id),
        posted_at TIMESTAMPTZ,
        void_date DATE,
        void_reason TEXT,
        voided_at TIMESTAMPTZ,
        voided_by UUID,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `.execute(db);
    await sql`CREATE INDEX financial_credit_notes_customer_idx ON financial_credit_notes (customer_id)`.execute(db);
    await sql`CREATE INDEX financial_credit_notes_invoice_idx ON financial_credit_notes (sales_invoice_id) WHERE sales_invoice_id IS NOT NULL`.execute(db);

    await sql`
      CREATE TABLE financial_credit_note_lines (
        id UUID PRIMARY KEY,
        financial_credit_note_id UUID NOT NULL REFERENCES financial_credit_notes (id) ON DELETE CASCADE,
        line_order INTEGER NOT NULL,
        description TEXT NOT NULL,
        product_variant_id UUID REFERENCES product_variants (id) ON DELETE RESTRICT,
        cost_center_id UUID REFERENCES cost_centers (id) ON DELETE SET NULL,
        amount BIGINT NOT NULL CHECK (amount > 0),
        net_amount BIGINT NOT NULL,
        taxes JSONB NOT NULL DEFAULT '[]'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `.execute(db);
    await sql`CREATE INDEX financial_credit_note_lines_note_idx ON financial_credit_note_lines (financial_credit_note_id)`.execute(db);

    await sql`
      CREATE TABLE financial_credit_note_allocations (
        id UUID PRIMARY KEY,
        financial_credit_note_id UUID NOT NULL REFERENCES financial_credit_notes (id) ON DELETE CASCADE,
        sales_invoice_id UUID NOT NULL REFERENCES sales_invoices (id) ON DELETE RESTRICT,
        amount BIGINT NOT NULL CHECK (amount > 0),
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `.execute(db);
    await sql`CREATE INDEX financial_credit_note_allocations_note_idx ON financial_credit_note_allocations (financial_credit_note_id)`.execute(db);
    await sql`CREATE INDEX financial_credit_note_allocations_invoice_idx ON financial_credit_note_allocations (sales_invoice_id)`.execute(db);
  },
};

export default migration;
