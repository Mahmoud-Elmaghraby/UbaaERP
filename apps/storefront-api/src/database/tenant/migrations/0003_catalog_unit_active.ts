import { sql } from 'kysely';
import type { StorefrontTenantMigration } from '../migration.types';

/**
 * A unit the source stopped selling is switched off, never deleted: past order lines point at it (FK), and the
 * customer's order history must still show it.
 */
const migration: StorefrontTenantMigration = {
  name: '0003_catalog_unit_active.ts',
  async up(db) {
    await sql`ALTER TABLE catalog_units ADD COLUMN active BOOLEAN NOT NULL DEFAULT TRUE`.execute(db);
  },
};

export default migration;
