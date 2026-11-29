import { sql } from 'kysely';
import type { TenantMigration } from '../migration.types';

/**
 * Treasury access per user and default cash boxes per branch (pre-go-live gaps #97, #101, #102, #104 —
 * owner's decisions 2026-11-29, see 07-decisions-log).
 *
 * user_treasury_access (#104): which treasuries a user may receive money into (can_deposit) and pay
 * money out of (can_withdraw), like Daftra's per-treasury Deposit / Withdraw permissions and Qoyod's
 * per-user "accounts to pay from / collect into". A user with no rows keeps every treasury of their
 * branches (the branch limit still applies); an Owner is never limited.
 *
 * users.default_treasury_id (#101): the user's own default box (e.g. a rep's custody or a shop's
 * drawer), preselected and used when a cash document names none.
 *
 * treasuries_one_default (#101): the default cash / bank box is now one per branch, kind and currency —
 * a shop's cash no longer lands in HQ's box by default.
 */
const migration: TenantMigration = {
  name: '0155_treasury_access',
  async up(db) {
    await sql`
      CREATE TABLE user_treasury_access (
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        treasury_id UUID NOT NULL REFERENCES treasuries(id) ON DELETE CASCADE,
        can_deposit BOOLEAN NOT NULL DEFAULT TRUE,
        can_withdraw BOOLEAN NOT NULL DEFAULT FALSE,
        PRIMARY KEY (user_id, treasury_id),
        CONSTRAINT user_treasury_access_some_right CHECK (can_deposit OR can_withdraw)
      )
    `.execute(db);
    await sql`CREATE INDEX user_treasury_access_treasury_idx ON user_treasury_access (treasury_id)`.execute(db);
    await sql`ALTER TABLE users ADD COLUMN default_treasury_id UUID REFERENCES treasuries(id) ON DELETE SET NULL`.execute(db);
    await sql`DROP INDEX IF EXISTS treasuries_one_default`.execute(db);
    await sql`CREATE UNIQUE INDEX treasuries_one_default ON treasuries (branch_id, kind, currency) WHERE is_default`.execute(db);
  },
};

export default migration;
