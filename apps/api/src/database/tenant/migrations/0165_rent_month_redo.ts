import { sql } from 'kysely';
import type { TenantMigration } from '../migration.types';

/**
 * W8 (docs/handover/10-simulation-report.md, owner's pick 2026-12-06): a voided or skipped rent month can be made again
 * by hand («أعد إنشاء إيجار الشهر»), as a new draft month (new RT- number) that names the one it replaces. The schedule
 * still never makes a month twice on its own (benchmark: Odoo / Zoho / QuickBooks / Oracle never regenerate a cancelled
 * recurring charge automatically; CourtReserve and QuickBooks offer a manual regenerate / use-template action).
 *
 *  - one live (draft or posted) month per contract and due date — was one month ever, voided and skipped included;
 *  - replaces_charge_id: the voided / skipped month this one replaces; replaced at most once.
 */
const migration: TenantMigration = {
  name: '0165_rent_month_redo',
  async up(db) {
    await sql`ALTER TABLE vehicle_rent_charges DROP CONSTRAINT vehicle_rent_charges_month`.execute(db);
    await sql`
      CREATE UNIQUE INDEX vehicle_rent_charges_live_month_idx
        ON vehicle_rent_charges (contract_id, due_date) WHERE status IN ('draft', 'posted')
    `.execute(db);
    await sql`ALTER TABLE vehicle_rent_charges ADD COLUMN replaces_charge_id UUID REFERENCES vehicle_rent_charges (id)`.execute(db);
    await sql`
      CREATE UNIQUE INDEX vehicle_rent_charges_replaces_idx
        ON vehicle_rent_charges (replaces_charge_id) WHERE replaces_charge_id IS NOT NULL
    `.execute(db);
  },
};

export default migration;
