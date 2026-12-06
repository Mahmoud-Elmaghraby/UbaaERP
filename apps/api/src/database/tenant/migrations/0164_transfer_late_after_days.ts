import { sql } from 'kysely';
import type { TenantMigration } from '../migration.types';

/**
 * W7 (docs/handover/10-simulation-report.md): a dispatched transfer still «in transit» after this many days counts as
 * late — the receiving storekeeper sees it on the home page and as «متأخر» in the transfers list. Default 1 day (a
 * van unload or a same-city transfer arrives the same day); a company with far branches raises it.
 */
const migration: TenantMigration = {
  name: '0164_transfer_late_after_days',
  async up(db) {
    await sql`
      ALTER TABLE inventory_settings
        ADD COLUMN transfer_late_after_days INTEGER NOT NULL DEFAULT 1
          CHECK (transfer_late_after_days BETWEEN 1 AND 60)
    `.execute(db);
  },
};

export default migration;
