import { sql } from 'kysely';
import type { TenantMigration } from '../migration.types';
import { OWNER_ROLE_ID } from '../well-known-ids';

/**
 * The rep's van as a warehouse, part 1 (owner's decisions 2026-11-30 — see docs/handover/07-decisions-log.md).
 *
 * Benchmark: Odoo has no van sales in core (third-party Van Sales apps load / unload a van location per
 * session); Daftra keeps stock per warehouse or per employee; Qoyod and Wafeq only have plain warehouses.
 * Here a van is its own warehouse, so it has its own balance, reports, counts and damaged location (#88).
 *
 *  - warehouses.kind: 'standard' or 'van'. A van may name the warehouse it is loaded from
 *    (load_from_warehouse_id), the default source of its load requests.
 *  - sales_reps.van_warehouse_id: the rep's van, at most one rep per van. The link sits on the rep (Sales
 *    depends on Inventory, never the other way round).
 *  - Loading is the existing transfer cycle (draft → in transit → received): the rep's draft transfer into
 *    his van is his load request, the storekeeper edits and dispatches it, the rep confirms receipt.
 *  - inventory.van.use: request loads for one's own van, confirm their receipt and see the van's stock —
 *    without the storekeeper's transfer keys. Granted to the Owner.
 *  - The 'sales.vans' activity switch starts off: only a company that runs vans sees them.
 */
const migration: TenantMigration = {
  name: '0158_rep_vans',
  async up(db) {
    await sql`
      ALTER TABLE warehouses
        ADD COLUMN kind TEXT NOT NULL DEFAULT 'standard' CHECK (kind IN ('standard', 'van')),
        ADD COLUMN load_from_warehouse_id UUID REFERENCES warehouses (id) ON DELETE SET NULL,
        ADD CONSTRAINT warehouses_load_from_van_only CHECK (load_from_warehouse_id IS NULL OR kind = 'van'),
        ADD CONSTRAINT warehouses_load_from_not_self CHECK (load_from_warehouse_id IS NULL OR load_from_warehouse_id <> id)
    `.execute(db);
    await sql`
      ALTER TABLE sales_reps
        ADD COLUMN van_warehouse_id UUID REFERENCES warehouses (id) ON DELETE RESTRICT
    `.execute(db);
    await sql`CREATE UNIQUE INDEX sales_reps_van_warehouse_idx ON sales_reps (van_warehouse_id) WHERE van_warehouse_id IS NOT NULL`.execute(db);

    await sql`
      INSERT INTO permissions (id, key, description)
      VALUES (gen_random_uuid(), 'inventory.van.use', 'Request loads for one''s own van, confirm their receipt and see the van''s stock')
      ON CONFLICT (key) DO NOTHING
    `.execute(db);
    await sql`
      INSERT INTO role_permissions (role_id, permission_id)
      SELECT ${OWNER_ROLE_ID}::uuid, p.id FROM permissions p
      WHERE p.key = 'inventory.van.use' AND EXISTS (SELECT 1 FROM roles WHERE id = ${OWNER_ROLE_ID}::uuid)
      ON CONFLICT DO NOTHING
    `.execute(db);

    await sql`
      INSERT INTO tenant_feature_toggles (feature_key, enabled, updated_at)
      VALUES ('sales.vans', false, now())
      ON CONFLICT (feature_key) DO NOTHING
    `.execute(db);
  },
};

export default migration;
