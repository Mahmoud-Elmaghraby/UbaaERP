import { sql } from 'kysely';
import type { TenantMigration } from '../migration.types';

/**
 * Prepaid expenses and deferred revenue (مصروفات مقدمة / إيرادات مؤجلة):
 * a schedule spreads an amount already booked to a balance-sheet account
 * (prepaid asset / deferred revenue liability) over N months, releasing an
 * equal share to the P&L account at each month end (the last month takes
 * the rounding rest). The initial recognition is NOT posted here — it comes
 * from the purchase invoice, voucher or manual entry that paid or billed it.
 *
 * One row per month in amortisation_schedule_lines; journal_entry_id is set
 * once that month's AUTO entry exists (source 'amortisation_schedule', source
 * id = the line id), so a month is never released twice.
 */
const migration: TenantMigration = {
  name: '0136_amortisation_schedules',
  async up(db) {
    await sql`
      CREATE TABLE amortisation_schedules (
        id UUID PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('prepaid_expense', 'deferred_revenue')),
        name TEXT NOT NULL,
        total_amount BIGINT NOT NULL CHECK (total_amount > 0),
        start_month DATE NOT NULL,
        months INTEGER NOT NULL CHECK (months BETWEEN 1 AND 600),
        balance_account_id UUID NOT NULL REFERENCES chart_of_accounts (id),
        pnl_account_id UUID NOT NULL REFERENCES chart_of_accounts (id),
        cost_center_id UUID REFERENCES cost_centers (id) ON DELETE SET NULL,
        branch_id UUID REFERENCES branches (id) ON DELETE SET NULL,
        status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'completed', 'cancelled')),
        notes TEXT,
        activated_at TIMESTAMPTZ,
        cancelled_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        CHECK (balance_account_id <> pnl_account_id)
      )
    `.execute(db);
    await sql`
      CREATE TABLE amortisation_schedule_lines (
        id UUID PRIMARY KEY,
        schedule_id UUID NOT NULL REFERENCES amortisation_schedules (id) ON DELETE CASCADE,
        line_no INTEGER NOT NULL CHECK (line_no > 0),
        period_end DATE NOT NULL,
        amount BIGINT NOT NULL CHECK (amount > 0),
        journal_entry_id UUID REFERENCES journal_entries (id) ON DELETE SET NULL,
        posted_at TIMESTAMPTZ,
        last_error TEXT,
        last_attempt_at TIMESTAMPTZ,
        UNIQUE (schedule_id, line_no)
      )
    `.execute(db);
    await sql`
      CREATE INDEX amortisation_schedule_lines_due_idx
        ON amortisation_schedule_lines (period_end)
        WHERE journal_entry_id IS NULL
    `.execute(db);
  },
};

export default migration;
