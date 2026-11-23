import { sql } from 'kysely';
import type { TenantMigration } from '../migration.types';

/**
 * Cash custody (عُهد) as a treasury kind (decision 2026-11-20; booked like Qoyod / Daftra):
 * a 'custody' treasury is money in an employee's hands, on an asset account such as
 * "عهد الموظفين". Funding = a transfer into it; settlement = expense vouchers out of it (receipt
 * attached); the remainder goes back by transfer. Controls:
 *  - custody_limit_amount: the balance can't be topped up above it;
 *  - settlement_days: a custody funded longer ago than this and not settled shows as overdue;
 *  - allow_top_up: false = no new funding while a balance is still unsettled (one custody at a
 *    time); true = a standing float (عهدة مستديمة) that is replenished.
 *  - cost_center_id: default cost centre of its expense vouchers (e.g. the vehicle).
 * Vouchers get an optional cost_center_id, carried onto the expense / income journal line.
 */
const migration: TenantMigration = {
  name: '0138_custody_treasuries',
  async up(db) {
    await sql`ALTER TABLE treasuries DROP CONSTRAINT IF EXISTS treasuries_kind_check`.execute(db);
    await sql`
      ALTER TABLE treasuries
        ADD CONSTRAINT treasuries_kind_check CHECK (kind IN ('cash', 'bank', 'wallet', 'custody')),
        ADD COLUMN employee_id UUID REFERENCES employees (id),
        ADD COLUMN custody_limit_amount BIGINT CHECK (custody_limit_amount IS NULL OR custody_limit_amount > 0),
        ADD COLUMN settlement_days INTEGER CHECK (settlement_days IS NULL OR settlement_days BETWEEN 1 AND 365),
        ADD COLUMN allow_top_up BOOLEAN NOT NULL DEFAULT FALSE,
        ADD COLUMN cost_center_id UUID REFERENCES cost_centers (id),
        ADD CONSTRAINT treasuries_custody_employee_chk CHECK (kind <> 'custody' OR employee_id IS NOT NULL)
    `.execute(db);
    // Every custody shares one asset account ("عهد الموظفين"), told apart by its treasury: the
    // one-account-per-treasury rule stays for cash boxes, banks and wallets only.
    await sql`ALTER TABLE treasuries DROP CONSTRAINT IF EXISTS treasuries_chart_of_account_unique`.execute(db);
    await sql`
      CREATE UNIQUE INDEX treasuries_chart_of_account_unique
        ON treasuries (chart_of_account_id) WHERE chart_of_account_id IS NOT NULL AND kind <> 'custody'
    `.execute(db);
    await sql`CREATE INDEX treasuries_employee_idx ON treasuries (employee_id) WHERE employee_id IS NOT NULL`.execute(db);
    await sql`ALTER TABLE treasury_vouchers ADD COLUMN cost_center_id UUID REFERENCES cost_centers (id)`.execute(db);
  },
};

export default migration;
