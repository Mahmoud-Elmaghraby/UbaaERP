import { sql } from 'kysely';
import type { TenantMigration } from '../migration.types';

/**
 * The last TOTP time step a user signed in with (security review 2026-12-09). A code is accepted for its own 30 s
 * step ±1, so without this one code worked again for about 90 seconds; now a step at or below the last one is
 * refused. Cleared when 2FA is turned off or set up again.
 */
const migration: TenantMigration = {
  name: '0167_totp_last_step',
  async up(db) {
    await sql`ALTER TABLE users ADD COLUMN totp_last_step BIGINT`.execute(db);
  },
};

export default migration;
