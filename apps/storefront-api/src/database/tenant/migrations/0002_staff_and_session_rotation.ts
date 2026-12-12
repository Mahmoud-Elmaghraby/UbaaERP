import { sql } from 'kysely';
import type { StorefrontTenantMigration } from '../migration.types';

/**
 * - staff_users: the client's own staff who use the storefront panel (invite customers, approve sign-ups). Kept in
 *   the client's schema, a separate realm from customers and from the ERP's users. Created by our operators with the
 *   `db:create-staff` command; a self-service staff screen can come with the panel.
 * - customer_sessions.previous_refresh_hash: the token a rotation replaced. Seeing it again means a stolen or
 *   replayed refresh token, so the whole session is revoked.
 */
const migration: StorefrontTenantMigration = {
  name: '0002_staff_and_session_rotation.ts',
  async up(db) {
    await sql`
      CREATE TABLE staff_users (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        email TEXT NOT NULL UNIQUE CHECK (email = lower(email)),
        name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        active BOOLEAN NOT NULL DEFAULT TRUE,
        failed_logins INTEGER NOT NULL DEFAULT 0,
        locked_until TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );

      ALTER TABLE customer_sessions ADD COLUMN previous_refresh_hash TEXT;
      CREATE INDEX customer_sessions_previous_hash_idx ON customer_sessions (previous_refresh_hash)
        WHERE previous_refresh_hash IS NOT NULL;
    `.execute(db);
  },
};

export default migration;
