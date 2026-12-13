import { sql } from 'kysely';
import type { StorefrontTenantMigration } from '../migration.types';

/**
 * The customer's own account basics (review batch 2, owner 2026-12-13):
 * - Delete account (an app-store requirement): the row is kept — orders point at it and stay as business records — but
 *   its sign-in data is wiped and the link to the source customer is undone, so the ERP customer and its invoices are
 *   untouched and the phone can sign up again. `status = 'deleted'` marks it; staff never see it again.
 * - Forgot password: staff issue a one-time reset code from the panel (no SMS). Kept apart from the invite code, which
 *   only ever opens an account that was never active.
 * - shop_profile: the shop's contact details and privacy policy, edited in the panel, shown in the app and on a public
 *   page (the stores ask for a privacy-policy link). One row.
 */
const migration: StorefrontTenantMigration = {
  name: '0006_account_self_service.ts',
  async up(db) {
    await sql`
      ALTER TABLE customers DROP CONSTRAINT customers_status_check;
      ALTER TABLE customers ADD CONSTRAINT customers_status_check
        CHECK (status IN ('invited', 'pending_approval', 'active', 'rejected', 'disabled', 'deleted'));
      ALTER TABLE customers ADD COLUMN deleted_at TIMESTAMPTZ;
      ALTER TABLE customers ADD COLUMN reset_code_hash TEXT;
      ALTER TABLE customers ADD COLUMN reset_expires_at TIMESTAMPTZ;

      CREATE TABLE shop_profile (
        id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
        display_name TEXT,
        phone TEXT,
        whatsapp TEXT,
        address TEXT,
        privacy_policy TEXT,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `.execute(db);
  },
};

export default migration;
