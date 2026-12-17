import { sql } from 'kysely';
import type { TenantMigration } from '../migration.types';

/**
 * Price lists by unit and by date (gap #92, 2026-12-17):
 *  - price_list_items.unit_of_measure_id: a list price for one trading unit (a carton at its own price, not
 *    N × the piece price); NULL = the base unit, as before. Its min_quantity is then counted in that unit.
 *  - price_list_items.valid_from / valid_to: a temporary offer (inclusive dates); NULL = open.
 *  - price_lists.valid_from / valid_to: the whole list applies only between these dates (inclusive); NULL = open.
 * The unique key now includes the unit and both dates, so a regular price and a dated offer can sit side by side.
 */
const migration: TenantMigration = {
  name: '0174_price_list_units_and_dates',
  async up(db) {
    await sql`
      ALTER TABLE price_lists
        ADD COLUMN valid_from DATE,
        ADD COLUMN valid_to DATE,
        ADD CONSTRAINT price_lists_validity_ck CHECK (valid_from IS NULL OR valid_to IS NULL OR valid_to >= valid_from)
    `.execute(db);
    await sql`
      ALTER TABLE price_list_items
        ADD COLUMN unit_of_measure_id UUID REFERENCES units_of_measure(id),
        ADD COLUMN valid_from DATE,
        ADD COLUMN valid_to DATE,
        ADD CONSTRAINT price_list_items_validity_ck CHECK (valid_from IS NULL OR valid_to IS NULL OR valid_to >= valid_from)
    `.execute(db);
    await sql`DROP INDEX price_list_items_uq`.execute(db);
    await sql`
      CREATE UNIQUE INDEX price_list_items_uq ON price_list_items (
        price_list_id, product_id,
        COALESCE(product_variant_id, '00000000-0000-0000-0000-000000000000'::uuid),
        COALESCE(unit_of_measure_id, '00000000-0000-0000-0000-000000000000'::uuid),
        min_quantity,
        COALESCE(valid_from, DATE '0001-01-01'),
        COALESCE(valid_to, DATE '9999-12-31')
      )
    `.execute(db);
  },
};

export default migration;
