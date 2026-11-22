import { sql } from 'kysely';
import type { TenantMigration } from '../migration.types';

/**
 * Depreciation resilience (pre-go-live audit 2026-11-20): the monthly depreciation run used to
 * post all assets of a month in one entry and stop at the first failure — one asset whose expense
 * account had been deactivated held back the depreciation of every other asset, silently (the
 * scheduler only logged it).
 *
 * The run now isolates failures per asset and per month (FixedAssetsService.runDepreciation) and
 * records the latest failure on the asset, so the fixed assets page can show which asset is stuck
 * and why. Cleared again by the asset's next successful month.
 */
const migration: TenantMigration = {
  name: '0134_fixed_asset_depreciation_error',
  up: async (db) => {
    await sql`
      ALTER TABLE fixed_assets
        ADD COLUMN last_depreciation_error TEXT,
        ADD COLUMN last_depreciation_error_at TIMESTAMPTZ
    `.execute(db);
  },
};

export default migration;
