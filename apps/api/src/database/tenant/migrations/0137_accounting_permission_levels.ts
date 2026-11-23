import { sql } from 'kysely';
import type { TenantMigration } from '../migration.types';

/**
 * Accounting permissions in four levels (pre-go-live audit; Qoyod, Daftra and Odoo separate these):
 *  - accounting.view     — read: reports, ledgers, entries, chart of accounts, settings (no changes);
 *  - accounting.manage   — journal entries, chart of accounts, cost centers, assets, budgets, bank work;
 *  - accounting.approve  — (migration 0106) posting entries when approval is required;
 *  - accounting.periods  — close / reopen periods and fiscal years, and the account mappings
 *                          (Accounting › Settings), which change where every automatic entry goes.
 * Every role that manages accounting today keeps everything it could do (gets view + periods).
 */
const migration: TenantMigration = {
  name: '0137_accounting_permission_levels',
  async up(db) {
    await sql`
      INSERT INTO permissions (id, key, description)
      VALUES
        (gen_random_uuid(), 'accounting.view', 'View accounting reports, ledgers and entries'),
        (gen_random_uuid(), 'accounting.periods', 'Close and reopen accounting periods and fiscal years; change account mappings')
      ON CONFLICT (key) DO NOTHING
    `.execute(db);
    await sql`
      INSERT INTO role_permissions (role_id, permission_id)
      SELECT DISTINCT rp.role_id, p.id
      FROM role_permissions rp
      JOIN permissions old ON old.id = rp.permission_id AND old.key = 'accounting.manage'
      CROSS JOIN permissions p
      WHERE p.key IN ('accounting.view', 'accounting.periods')
      ON CONFLICT DO NOTHING
    `.execute(db);
  },
};

export default migration;
