import { sql } from 'kysely';
import type { TenantMigration } from '../migration.types';
import { OWNER_ROLE_ID } from '../well-known-ids';

/**
 * The rep's van, part 3: the rep's settlement (تسوية المندوب, VS-) — owner's decisions 2026-11-30, see
 * docs/handover/07-decisions-log.md. Benchmark: Odoo's van-sales apps close a session with a validated
 * unload and a cash count; OCA fieldservice_route_stock books a vehicle's count difference on the driver;
 * Qoyod shows the gap between issued goods, sales and cash as a custody shortage.
 *
 *  - van_settlements: one per rep's van, covering the last approved settlement's count → this count. The
 *    count is a snapshot (count_at): selling may go on, later movements fall into the next period. Cash is
 *    the rep's own box (users.default_treasury_id). Draft → approved (stock differences, unload transfers,
 *    hand-over, cash difference and a loan on the rep — through the outbox) → voided (mirror entries).
 *  - van_settlement_lines: per item / location / lot on the van: the period's movements, expected (the
 *    on-hand at the count), counted, unloaded, and the difference's value at approval.
 *  - van_settlement_cheques: cheques the rep collected in the period, ticked as handed over.
 *  - hr_loans.van_settlement_id: a shortage charged to the rep is one loan without a treasury (the
 *    settlement's own entry debits employee advances); paid back from salary or in cash like any loan.
 *  - accounting_settings.other_income_account_id (44): the difference over cost when stock shortage is
 *    charged at the selling price.
 *  - A «عجز عربيات المناديب» stock-adjustment reason: stock shortage booked as an expense / surplus.
 *  - inventory.van_settlements.manage (count any van) and .approve (approve / void); a rep counts his own
 *    van with inventory.van.use.
 */
const PERMISSIONS: [string, string][] = [
  ['inventory.van_settlements.manage', 'Prepare and count the settlement of any rep\'s van'],
  ['inventory.van_settlements.approve', 'Approve or void reps\' van settlements'],
];

const migration: TenantMigration = {
  name: '0159_van_settlements',
  async up(db) {
    await sql`
      CREATE TABLE van_settlements (
        id UUID PRIMARY KEY,
        number TEXT NOT NULL UNIQUE,
        van_warehouse_id UUID NOT NULL REFERENCES warehouses (id) ON DELETE RESTRICT,
        sales_rep_id UUID NOT NULL REFERENCES sales_reps (id) ON DELETE RESTRICT,
        branch_id UUID REFERENCES branches (id) ON DELETE SET NULL,
        status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'voided')),
        settlement_date DATE NOT NULL,
        period_from TIMESTAMPTZ,
        count_at TIMESTAMPTZ NOT NULL,
        currency TEXT NOT NULL,
        cash_treasury_id UUID REFERENCES treasuries (id) ON DELETE RESTRICT,
        cash_opening_minor BIGINT NOT NULL DEFAULT 0,
        cash_collections_minor BIGINT NOT NULL DEFAULT 0,
        cash_expenses_minor BIGINT NOT NULL DEFAULT 0,
        cash_handed_over_minor BIGINT NOT NULL DEFAULT 0,
        cash_other_minor BIGINT NOT NULL DEFAULT 0,
        cash_expected_minor BIGINT NOT NULL DEFAULT 0,
        cash_counted_minor BIGINT CHECK (cash_counted_minor IS NULL OR cash_counted_minor >= 0),
        hand_over_minor BIGINT NOT NULL DEFAULT 0 CHECK (hand_over_minor >= 0),
        hand_over_treasury_id UUID REFERENCES treasuries (id) ON DELETE RESTRICT,
        cash_treatment TEXT CHECK (cash_treatment IN ('rep', 'expense', 'paid')),
        stock_treatment TEXT CHECK (stock_treatment IN ('rep', 'expense', 'paid')),
        stock_price_basis TEXT CHECK (stock_price_basis IN ('cost', 'selling')),
        stock_shortage_cost_minor BIGINT NOT NULL DEFAULT 0,
        stock_shortage_charge_minor BIGINT NOT NULL DEFAULT 0,
        stock_surplus_cost_minor BIGINT NOT NULL DEFAULT 0,
        employee_id UUID REFERENCES employees (id) ON DELETE RESTRICT,
        loan_minor BIGINT NOT NULL DEFAULT 0,
        loan_installments INTEGER CHECK (loan_installments IS NULL OR loan_installments BETWEEN 1 AND 120),
        loan_first_month DATE,
        unload_transfer_id UUID REFERENCES stock_transfers (id) ON DELETE RESTRICT,
        unload_damaged_transfer_id UUID REFERENCES stock_transfers (id) ON DELETE RESTRICT,
        notes TEXT,
        created_by UUID REFERENCES users (id) ON DELETE SET NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        approved_by UUID REFERENCES users (id) ON DELETE SET NULL,
        approved_at TIMESTAMPTZ,
        void_date DATE,
        void_reason TEXT,
        voided_by UUID REFERENCES users (id) ON DELETE SET NULL,
        voided_at TIMESTAMPTZ,
        CONSTRAINT van_settlements_hand_over_box CHECK (status = 'draft' OR hand_over_minor = 0 OR hand_over_treasury_id IS NOT NULL)
      )
    `.execute(db);
    // One open settlement per van; the last approved one is the next one's starting point.
    await sql`CREATE UNIQUE INDEX van_settlements_one_draft ON van_settlements (van_warehouse_id) WHERE status = 'draft'`.execute(db);
    await sql`CREATE INDEX van_settlements_van_idx ON van_settlements (van_warehouse_id, count_at)`.execute(db);
    await sql`CREATE INDEX van_settlements_rep_idx ON van_settlements (sales_rep_id)`.execute(db);

    await sql`
      CREATE TABLE van_settlement_lines (
        id UUID PRIMARY KEY,
        settlement_id UUID NOT NULL REFERENCES van_settlements (id) ON DELETE CASCADE,
        product_variant_id UUID NOT NULL REFERENCES product_variants (id) ON DELETE RESTRICT,
        location_id UUID NOT NULL REFERENCES warehouse_locations (id) ON DELETE RESTRICT,
        lot_number TEXT,
        expiry_date DATE,
        opening NUMERIC(18,4) NOT NULL DEFAULT 0,
        loaded NUMERIC(18,4) NOT NULL DEFAULT 0,
        returned NUMERIC(18,4) NOT NULL DEFAULT 0,
        sold NUMERIC(18,4) NOT NULL DEFAULT 0,
        transferred_out NUMERIC(18,4) NOT NULL DEFAULT 0,
        adjusted NUMERIC(18,4) NOT NULL DEFAULT 0,
        expected NUMERIC(18,4) NOT NULL DEFAULT 0,
        counted NUMERIC(18,4) CHECK (counted IS NULL OR counted >= 0),
        unload NUMERIC(18,4) NOT NULL DEFAULT 0 CHECK (unload >= 0),
        difference_cost_minor BIGINT,
        difference_charge_minor BIGINT,
        added_by_hand BOOLEAN NOT NULL DEFAULT false
      )
    `.execute(db);
    await sql`
      CREATE UNIQUE INDEX van_settlement_lines_key
        ON van_settlement_lines (settlement_id, product_variant_id, location_id, COALESCE(lot_number, ''))
    `.execute(db);

    await sql`
      CREATE TABLE van_settlement_cheques (
        settlement_id UUID NOT NULL REFERENCES van_settlements (id) ON DELETE CASCADE,
        payment_received_id UUID NOT NULL REFERENCES payments_received (id) ON DELETE RESTRICT,
        handed_over BOOLEAN NOT NULL DEFAULT false,
        PRIMARY KEY (settlement_id, payment_received_id)
      )
    `.execute(db);

    // A loan made by a settlement has no treasury: the settlement's entry debits employee advances.
    await sql`ALTER TABLE hr_loans ADD COLUMN van_settlement_id UUID REFERENCES van_settlements (id) ON DELETE RESTRICT`.execute(db);
    await sql`CREATE UNIQUE INDEX hr_loans_van_settlement_key ON hr_loans (van_settlement_id) WHERE van_settlement_id IS NOT NULL`.execute(db);
    await sql`ALTER TABLE hr_loans DROP CONSTRAINT IF EXISTS hr_loans_paid_out`.execute(db);
    await sql`
      ALTER TABLE hr_loans
        ADD CONSTRAINT hr_loans_paid_out CHECK (
          (status IN ('active', 'closed', 'voided')) = (disbursed_on IS NOT NULL AND (treasury_id IS NOT NULL OR van_settlement_id IS NOT NULL))
        )
    `.execute(db);

    await sql`ALTER TABLE accounting_settings ADD COLUMN other_income_account_id UUID REFERENCES chart_of_accounts (id) ON DELETE SET NULL`.execute(db);
    await sql`
      UPDATE accounting_settings
         SET other_income_account_id = (SELECT id FROM chart_of_accounts WHERE code = '44' AND is_group = FALSE AND is_active = TRUE)
    `.execute(db);

    await sql`
      INSERT INTO stock_adjustment_reasons (id, name, direction, sort_order)
      SELECT gen_random_uuid(), 'عجز عربيات المناديب', 'both', 90
      WHERE NOT EXISTS (SELECT 1 FROM stock_adjustment_reasons WHERE name = 'عجز عربيات المناديب')
    `.execute(db);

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
      WHERE p.key LIKE 'inventory.van_settlements.%' AND EXISTS (SELECT 1 FROM roles WHERE id = ${OWNER_ROLE_ID}::uuid)
      ON CONFLICT DO NOTHING
    `.execute(db);
  },
};

export default migration;
