import { sql } from 'kysely';
import type { TenantMigration } from '../migration.types';

/**
 * Gross profit on the income statement (gap audit 2026-11-20): the statement needs to know which
 * expense accounts are "cost of sales" (تكلفة المبيعات) so it can show
 *   revenue − cost of sales = gross profit (مجمل الربح), − operating expenses = net profit.
 *
 * is_cost_of_sales is a plain flag the accountant ticks on an expense account in the chart of
 * accounts. A flag on a group account covers every account under it (the report resolves that),
 * so new sub-accounts of a flagged group are cost of sales without anyone remembering to tick them.
 *
 * Backfill: the account mapped as COGS in accounting_settings (cogs_account_id) and everything
 * under it. Tenants that never opened accounting settings have no row yet (it is created lazily
 * with the default code 51), so the seeded 51 "تكلفة البضاعة المباعة" is used for them.
 */
const migration: TenantMigration = {
  name: '0133_chart_of_accounts_cost_of_sales',
  up: async (db) => {
    await sql`
      ALTER TABLE chart_of_accounts
        ADD COLUMN is_cost_of_sales BOOLEAN NOT NULL DEFAULT FALSE
    `.execute(db);
    await sql`
      WITH RECURSIVE cogs_root AS (
        SELECT COALESCE(
          (SELECT cogs_account_id FROM accounting_settings WHERE cogs_account_id IS NOT NULL LIMIT 1),
          CASE WHEN NOT EXISTS (SELECT 1 FROM accounting_settings)
            THEN (SELECT id FROM chart_of_accounts WHERE code = '51' AND account_type = 'expense')
          END
        ) AS id
      ),
      subtree AS (
        SELECT c.id FROM chart_of_accounts c JOIN cogs_root r ON c.id = r.id
        -- UNION (not ALL) de-duplicates, so a corrupt parent cycle ends instead of looping.
        UNION
        SELECT c.id FROM chart_of_accounts c JOIN subtree s ON c.parent_id = s.id
      )
      UPDATE chart_of_accounts
         SET is_cost_of_sales = TRUE
       WHERE id IN (SELECT id FROM subtree)
         AND account_type = 'expense'
    `.execute(db);
  },
};

export default migration;
