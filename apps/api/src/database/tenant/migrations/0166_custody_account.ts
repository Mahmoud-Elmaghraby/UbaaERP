import { sql } from 'kysely';
import type { TenantMigration } from '../migration.types';

/**
 * A dedicated «عهد الموظفين» account (1110) in the default chart (owner 2026-12-09).
 *
 * A custody (0138) must post to its own asset account, never to a mapped one (TREASURY.CUSTODY_ACCOUNT_SHARED) —
 * but the default chart's only candidate was 117 «عهد وسلف موظفين», which is the employee-advances mapping (0127).
 * So every new tenant was refused its first custody until someone added an account by hand. Now:
 *  - 1110 «عهد الموظفين» under 11, shared by every custody (told apart by its treasury), and the account a new
 *    custody takes when none is chosen (TreasuriesService);
 *  - 117 is renamed «سلف الموظفين» — what it now holds — only while it still carries the template's name.
 * Accounting settings get no new mapping: a mapped account is exactly what a custody may not use.
 */
const migration: TenantMigration = {
  name: '0166_custody_account',
  async up(db) {
    await sql`
      INSERT INTO chart_of_accounts (id, code, name, account_type, normal_balance, parent_id, is_group)
      SELECT gen_random_uuid(), '1110', 'عهد الموظفين', 'asset', 'debit', (SELECT id FROM chart_of_accounts WHERE code = '11'), FALSE
      WHERE NOT EXISTS (SELECT 1 FROM chart_of_accounts WHERE code = '1110')
        AND EXISTS (SELECT 1 FROM chart_of_accounts WHERE code = '11')
    `.execute(db);
    await sql`UPDATE chart_of_accounts SET name = 'سلف الموظفين' WHERE code = '117' AND name = 'عهد وسلف موظفين'`.execute(db);
  },
};

export default migration;
