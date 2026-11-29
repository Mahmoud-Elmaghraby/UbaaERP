import { sql } from 'kysely';
import type { TenantMigration } from '../migration.types';
import { OWNER_ROLE_ID } from '../well-known-ids';

/**
 * Sales reps' commissions (owner's decisions 2026-11-29, see 07-decisions-log; benchmarked against
 * Odoo's commission plans, Daftra's commission rules and payslip transfer, Qoyod and Wafeq — which
 * have no automatic commission).
 *
 *  - commission_plans: one plan per rep at a time (sales_reps.commission_plan_id), like Odoo / Daftra.
 *    basis 'invoiced' = posted invoices net of tax minus credit notes in the month; 'collected' = the
 *    month's posted receipts allocated to the rep's invoices, their pre-tax share. kind 'fixed' = one
 *    rate (the target only tracks); 'tiered' = the rate of the highest tier whose "from achievement %"
 *    the rep reached, applied to the whole amount (Odoo's levels).
 *  - sales_rep_targets: a monthly target per rep (company currency).
 *  - commission_sheets / _lines (CS-): the monthly sheet. Draft → approved (Dr commission expense /
 *    Cr commissions payable, through the outbox) → voided (mirror entry). Each approved line is
 *    settled through payroll (a rep linked to an employee while HR is on: a 'commission' pay
 *    adjustment the next open payroll month picks up, booked Dr commissions payable) or paid from a
 *    treasury (commission_payments, CMP-: Dr payable / Cr treasury, voidable).
 *  - sales_reps.commission_percentage (stored since 0110, never computed with) is replaced by the plan.
 *    No customer runs on real data yet (owner, 2026-11-29), so nothing is carried over.
 */
const ACCOUNTS = [
  { code: '5295', name: 'عمولات مندوبي المبيعات', type: 'expense', balance: 'debit', parent: '52', column: 'commission_expense_account_id' },
  { code: '2111', name: 'عمولات مستحقة للمندوبين', type: 'liability', balance: 'credit', parent: '21', column: 'commissions_payable_account_id' },
];

const PERMISSIONS: [string, string][] = [
  ['sales.commissions.view', 'See commission plans, targets and commission sheets'],
  ['sales.commissions.manage', 'Set commission plans and targets, prepare commission sheets and pay commissions'],
  ['sales.commissions.approve', 'Approve or void commission sheets'],
];

const migration: TenantMigration = {
  name: '0157_sales_commissions',
  async up(db) {
    await sql`
      CREATE TABLE commission_plans (
        id UUID PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        basis TEXT NOT NULL CHECK (basis IN ('invoiced', 'collected')),
        kind TEXT NOT NULL CHECK (kind IN ('fixed', 'tiered')),
        rate NUMERIC(6,3) CHECK (rate IS NULL OR (rate >= 0 AND rate <= 100)),
        is_active BOOLEAN NOT NULL DEFAULT true,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT commission_plans_fixed_rate CHECK ((kind = 'fixed') = (rate IS NOT NULL))
      )
    `.execute(db);
    await sql`
      CREATE TABLE commission_plan_tiers (
        id UUID PRIMARY KEY,
        plan_id UUID NOT NULL REFERENCES commission_plans (id) ON DELETE CASCADE,
        from_percent NUMERIC(7,2) NOT NULL CHECK (from_percent >= 0),
        rate NUMERIC(6,3) NOT NULL CHECK (rate >= 0 AND rate <= 100),
        CONSTRAINT commission_plan_tiers_unique UNIQUE (plan_id, from_percent)
      )
    `.execute(db);
    await sql`ALTER TABLE sales_reps ADD COLUMN commission_plan_id UUID REFERENCES commission_plans (id) ON DELETE RESTRICT`.execute(db);
    await sql`ALTER TABLE sales_reps DROP COLUMN commission_percentage`.execute(db);

    await sql`
      CREATE TABLE sales_rep_targets (
        id UUID PRIMARY KEY,
        sales_rep_id UUID NOT NULL REFERENCES sales_reps (id) ON DELETE CASCADE,
        month DATE NOT NULL CHECK (EXTRACT(DAY FROM month) = 1),
        target_minor BIGINT NOT NULL CHECK (target_minor > 0),
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT sales_rep_targets_unique UNIQUE (sales_rep_id, month)
      )
    `.execute(db);

    await sql`
      CREATE TABLE commission_sheets (
        id UUID PRIMARY KEY,
        number TEXT NOT NULL UNIQUE,
        month DATE NOT NULL CHECK (EXTRACT(DAY FROM month) = 1),
        status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'voided')),
        currency TEXT NOT NULL,
        notes TEXT,
        approved_by UUID REFERENCES users (id) ON DELETE SET NULL,
        approved_at TIMESTAMPTZ,
        void_date DATE,
        void_reason TEXT,
        voided_by UUID REFERENCES users (id) ON DELETE SET NULL,
        voided_at TIMESTAMPTZ,
        created_by UUID REFERENCES users (id) ON DELETE SET NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `.execute(db);
    await sql`CREATE UNIQUE INDEX commission_sheets_one_per_month ON commission_sheets (month) WHERE status <> 'voided'`.execute(db);

    await sql`
      CREATE TABLE commission_payments (
        id UUID PRIMARY KEY,
        number TEXT NOT NULL UNIQUE,
        sheet_id UUID NOT NULL REFERENCES commission_sheets (id) ON DELETE RESTRICT,
        treasury_id UUID NOT NULL REFERENCES treasuries (id) ON DELETE RESTRICT,
        paid_on DATE NOT NULL,
        amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
        currency TEXT NOT NULL,
        line_ids UUID[] NOT NULL,
        status TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'voided')),
        void_date DATE,
        void_reason TEXT,
        voided_by UUID REFERENCES users (id) ON DELETE SET NULL,
        voided_at TIMESTAMPTZ,
        created_by UUID REFERENCES users (id) ON DELETE SET NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `.execute(db);
    await sql`CREATE INDEX commission_payments_sheet_idx ON commission_payments (sheet_id)`.execute(db);
    await sql`CREATE INDEX commission_payments_treasury_idx ON commission_payments (treasury_id)`.execute(db);

    await sql`
      CREATE TABLE commission_sheet_lines (
        id UUID PRIMARY KEY,
        sheet_id UUID NOT NULL REFERENCES commission_sheets (id) ON DELETE CASCADE,
        sales_rep_id UUID NOT NULL REFERENCES sales_reps (id) ON DELETE RESTRICT,
        employee_id UUID REFERENCES employees (id) ON DELETE SET NULL,
        plan_id UUID REFERENCES commission_plans (id) ON DELETE SET NULL,
        plan_name TEXT NOT NULL,
        basis TEXT NOT NULL CHECK (basis IN ('invoiced', 'collected')),
        kind TEXT NOT NULL CHECK (kind IN ('fixed', 'tiered')),
        base_minor BIGINT NOT NULL,
        document_count INT NOT NULL DEFAULT 0,
        target_minor BIGINT,
        achievement_percent NUMERIC(9,2),
        rate NUMERIC(6,3) NOT NULL,
        computed_minor BIGINT NOT NULL CHECK (computed_minor >= 0),
        adjustment_minor BIGINT NOT NULL DEFAULT 0,
        adjustment_note TEXT,
        commission_minor BIGINT NOT NULL CHECK (commission_minor >= 0),
        branch_split JSONB NOT NULL DEFAULT '[]',
        warnings TEXT[] NOT NULL DEFAULT '{}',
        settlement TEXT CHECK (settlement IN ('payroll', 'treasury')),
        payment_id UUID REFERENCES commission_payments (id) ON DELETE SET NULL,
        CONSTRAINT commission_sheet_lines_unique UNIQUE (sheet_id, sales_rep_id),
        CONSTRAINT commission_sheet_lines_total CHECK (commission_minor = computed_minor + adjustment_minor)
      )
    `.execute(db);
    await sql`CREATE INDEX commission_sheet_lines_rep_idx ON commission_sheet_lines (sales_rep_id)`.execute(db);

    // Payroll side: a commission reaches the payslip as a pay adjustment HR cannot edit or delete.
    await sql`ALTER TABLE hr_pay_adjustments DROP CONSTRAINT IF EXISTS hr_pay_adjustments_kind_check`.execute(db);
    await sql`
      ALTER TABLE hr_pay_adjustments
        ADD CONSTRAINT hr_pay_adjustments_kind_check CHECK (kind IN ('bonus', 'penalty', 'commission')),
        ADD COLUMN commission_sheet_line_id UUID REFERENCES commission_sheet_lines (id) ON DELETE RESTRICT,
        ADD CONSTRAINT hr_pay_adjustments_commission_link CHECK ((kind = 'commission') = (commission_sheet_line_id IS NOT NULL))
    `.execute(db);
    await sql`CREATE UNIQUE INDEX hr_pay_adjustments_commission_line_key ON hr_pay_adjustments (commission_sheet_line_id) WHERE commission_sheet_line_id IS NOT NULL`.execute(db);
    await sql`ALTER TABLE hr_payroll_lines ADD COLUMN commission_minor BIGINT NOT NULL DEFAULT 0`.execute(db);

    for (const account of ACCOUNTS) {
      await sql`
        INSERT INTO chart_of_accounts (id, code, name, account_type, normal_balance, parent_id, is_group)
        SELECT gen_random_uuid(), ${account.code}, ${account.name}, ${account.type}, ${account.balance},
               (SELECT id FROM chart_of_accounts WHERE code = ${account.parent}), FALSE
        WHERE NOT EXISTS (SELECT 1 FROM chart_of_accounts WHERE code = ${account.code})
          AND EXISTS (SELECT 1 FROM chart_of_accounts WHERE code = ${account.parent})
      `.execute(db);
    }
    await sql`
      ALTER TABLE accounting_settings
        ADD COLUMN commission_expense_account_id UUID REFERENCES chart_of_accounts (id) ON DELETE SET NULL,
        ADD COLUMN commissions_payable_account_id UUID REFERENCES chart_of_accounts (id) ON DELETE SET NULL
    `.execute(db);
    for (const account of ACCOUNTS) {
      await sql`
        UPDATE accounting_settings
           SET ${sql.ref(account.column)} = (SELECT id FROM chart_of_accounts WHERE code = ${account.code} AND is_group = FALSE)
      `.execute(db);
    }

    for (const [key, description] of PERMISSIONS) {
      await sql`
        INSERT INTO permissions (id, key, description)
        VALUES (gen_random_uuid(), ${key}, ${description})
        ON CONFLICT (key) DO NOTHING
      `.execute(db);
    }
    await sql`
      INSERT INTO role_permissions (role_id, permission_id)
      SELECT ${OWNER_ROLE_ID}::uuid, p.id FROM permissions p
      WHERE p.key LIKE 'sales.commissions.%' AND EXISTS (SELECT 1 FROM roles WHERE id = ${OWNER_ROLE_ID}::uuid)
      ON CONFLICT DO NOTHING
    `.execute(db);
    // Whoever sets up the reps today keeps doing so: view + manage (approval stays with the Owner).
    await sql`
      INSERT INTO role_permissions (role_id, permission_id)
      SELECT DISTINCT rp.role_id, p.id
      FROM role_permissions rp
      JOIN permissions held ON held.id = rp.permission_id AND held.key = 'sales.settings.manage'
      CROSS JOIN permissions p
      WHERE p.key IN ('sales.commissions.view', 'sales.commissions.manage')
      ON CONFLICT DO NOTHING
    `.execute(db);
  },
};

export default migration;
