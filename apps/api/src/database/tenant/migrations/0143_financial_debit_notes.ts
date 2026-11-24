import { sql } from 'kysely';
import type { TenantMigration } from '../migration.types';

/**
 * Gap #70 — the financial debit note (إشعار مدين مالي): the supplier credits us after the purchase
 * with no goods going back — a discount / rebate, a price difference, an allowance for damaged
 * goods. The purchases mirror of 0142 (same tables, statuses, void and allocation rules).
 *
 * Posting: Dr payables (total) + withholding payable / Cr purchase allowances (net, per line cost
 * centre) + input VAT + input table tax. No stock and no inventory cost change: a new mapping
 * `purchase_allowances_account_id`, defaulted to the template's «خصم مكتسب» (code 53) when present.
 */
const migration: TenantMigration = {
  name: '0143_financial_debit_notes',
  async up(db) {
    await sql`
      CREATE TABLE financial_debit_notes (
        id UUID PRIMARY KEY,
        note_number TEXT NOT NULL UNIQUE,
        supplier_id UUID NOT NULL REFERENCES suppliers (id) ON DELETE RESTRICT,
        branch_id UUID REFERENCES branches (id),
        status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'posted', 'cancelled', 'voided')),
        note_date DATE NOT NULL,
        reason TEXT NOT NULL CHECK (reason IN ('discount', 'price_difference', 'damaged_goods', 'write_off', 'other')),
        purchase_invoice_id UUID REFERENCES purchase_invoices (id) ON DELETE RESTRICT,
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
    await sql`CREATE INDEX financial_debit_notes_supplier_idx ON financial_debit_notes (supplier_id)`.execute(db);
    await sql`CREATE INDEX financial_debit_notes_invoice_idx ON financial_debit_notes (purchase_invoice_id) WHERE purchase_invoice_id IS NOT NULL`.execute(db);

    await sql`
      CREATE TABLE financial_debit_note_lines (
        id UUID PRIMARY KEY,
        financial_debit_note_id UUID NOT NULL REFERENCES financial_debit_notes (id) ON DELETE CASCADE,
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
    await sql`CREATE INDEX financial_debit_note_lines_note_idx ON financial_debit_note_lines (financial_debit_note_id)`.execute(db);

    await sql`
      CREATE TABLE financial_debit_note_allocations (
        id UUID PRIMARY KEY,
        financial_debit_note_id UUID NOT NULL REFERENCES financial_debit_notes (id) ON DELETE CASCADE,
        purchase_invoice_id UUID NOT NULL REFERENCES purchase_invoices (id) ON DELETE RESTRICT,
        amount BIGINT NOT NULL CHECK (amount > 0),
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `.execute(db);
    await sql`CREATE INDEX financial_debit_note_allocations_note_idx ON financial_debit_note_allocations (financial_debit_note_id)`.execute(db);
    await sql`CREATE INDEX financial_debit_note_allocations_invoice_idx ON financial_debit_note_allocations (purchase_invoice_id)`.execute(db);
    await sql`
      ALTER TABLE accounting_settings
        ADD COLUMN purchase_allowances_account_id UUID REFERENCES chart_of_accounts(id) ON DELETE SET NULL
    `.execute(db);
    await sql`
      UPDATE accounting_settings
         SET purchase_allowances_account_id = (SELECT id FROM chart_of_accounts WHERE code = '53' AND is_group = FALSE)
    `.execute(db);
  },
};

export default migration;
