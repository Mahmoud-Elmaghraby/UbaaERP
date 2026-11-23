import { sql } from 'kysely';
import type { TenantMigration } from '../migration.types';

/**
 * A deduction component can be money the company owes someone else (decision 2026-11-20): the
 * employee's social-insurance share, salary tax, a court-ordered garnishment… Its account is a
 * liability (e.g. "هيئة التأمينات الاجتماعية - دائن"); the payroll entry then credits that account
 * with the month's amount instead of netting it out of the salaries expense:
 *   Dr salaries expense (net + installments + these deductions)
 *   Cr salaries payable (net) / Cr employee advances (installments) / Cr each liability account.
 * Null (the default) keeps today's behaviour: the deduction just lowers the expense (a penalty-like
 * deduction the company keeps). The employer's own share is a later, separate step.
 */
const migration: TenantMigration = {
  name: '0139_salary_component_liability',
  async up(db) {
    await sql`ALTER TABLE hr_salary_components ADD COLUMN liability_account_id UUID REFERENCES chart_of_accounts (id)`.execute(db);
    await sql`
      ALTER TABLE hr_salary_components ADD CONSTRAINT hr_salary_components_liability_kind_chk
        CHECK (liability_account_id IS NULL OR kind = 'deduction')
    `.execute(db);
  },
};

export default migration;
