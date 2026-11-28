import { sql } from 'kysely';
import type { TenantMigration } from '../migration.types';

/**
 * The audit log is append-only (pre-go-live gap #58, user decision 2026-11-28): a row, once written, can't be
 * changed or deleted — not through the API (there never was an endpoint) and not by anyone with database access
 * short of dropping the trigger, which itself needs the schema owner. An auditor can then rely on it.
 *
 * Users are deactivated, never deleted, so audit_logs.user_id's ON DELETE SET NULL never has to update a row; if a
 * user row were ever deleted, the trigger refuses it rather than lose who did what.
 */
const migration: TenantMigration = {
  name: '0147_audit_log_append_only',
  async up(db) {
    await sql`
      CREATE OR REPLACE FUNCTION audit_logs_append_only() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'audit_logs is append-only: % is not allowed', TG_OP
          USING ERRCODE = 'insufficient_privilege';
      END;
      $$
    `.execute(db);
    await sql`
      CREATE TRIGGER audit_logs_no_update_or_delete
      BEFORE UPDATE OR DELETE ON audit_logs
      FOR EACH ROW EXECUTE FUNCTION audit_logs_append_only()
    `.execute(db);
    await sql`
      CREATE TRIGGER audit_logs_no_truncate
      BEFORE TRUNCATE ON audit_logs
      FOR EACH STATEMENT EXECUTE FUNCTION audit_logs_append_only()
    `.execute(db);
  },
};

export default migration;
