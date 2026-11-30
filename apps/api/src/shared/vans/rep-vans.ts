import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../database/tenant/kysely-client';

/**
 * The rep's van (migration 0158): a warehouse of kind 'van' linked to one sales rep
 * (sales_reps.van_warehouse_id). Shared because Inventory (load requests, the van's stock) and
 * Sales (the rep form, selling from the van) both need to know whose van a warehouse is, and the
 * link lives on the Sales side.
 */
export interface RepVan {
  warehouseId: string;
  warehouseName: string;
  branchId: string;
  isActive: boolean;
  loadFromWarehouseId: string | null;
  salesRepId: string;
  salesRepName: string;
}

function base(db: Kysely<TenantDatabase>) {
  return db
    .selectFrom('sales_reps as r')
    .innerJoin('warehouses as w', 'w.id', 'r.van_warehouse_id')
    .select([
      'w.id as warehouseId',
      'w.name as warehouseName',
      'w.branch_id as branchId',
      'w.is_active as isActive',
      'w.load_from_warehouse_id as loadFromWarehouseId',
      'r.id as salesRepId',
      'r.name as salesRepName',
    ])
    .where('w.kind', '=', 'van');
}

/** The van of the active sales rep linked to this user, or null. */
export async function vanOfUser(db: Kysely<TenantDatabase>, userId: string): Promise<RepVan | null> {
  const row = await base(db).where('r.user_id', '=', userId).where('r.is_active', '=', true).orderBy('r.code').executeTakeFirst();
  return row ?? null;
}

/** The rep holding this van, or null (not a van, or nobody holds it). */
export async function vanByWarehouse(db: Kysely<TenantDatabase>, warehouseId: string): Promise<RepVan | null> {
  const row = await base(db).where('w.id', '=', warehouseId).executeTakeFirst();
  return row ?? null;
}

/** Migration 0159: the stock-adjustment reason a van settlement's stock shortage (as an expense) / surplus is booked on. */
export const VAN_SHORTAGE_REASON_NAME = 'عجز عربيات المناديب';
