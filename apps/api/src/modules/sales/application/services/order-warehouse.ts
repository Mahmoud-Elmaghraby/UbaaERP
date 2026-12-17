import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { resolveBranchId } from '../../../../shared/branches/branch-resolver';
import { BusinessRuleError } from '../errors';

/**
 * The warehouse a sales order is promised from (migration 0173, stock reservation — gap #93):
 * - given: it must be an active, ordinary warehouse (not a rep's van — vans are loaded, not ordered from);
 * - omitted: the order's branch's only active warehouse; none when the branch has several (the user picks one);
 * - null: none (the order reserves nothing).
 */
export async function resolveOrderWarehouseId(
  db: Kysely<TenantDatabase>,
  explicit: string | null | undefined,
  branchId: string | null | undefined,
): Promise<string | null> {
  if (explicit === null) return null;
  if (explicit !== undefined) {
    const warehouse = await db.selectFrom('warehouses').select(['id', 'is_active', 'kind']).where('id', '=', explicit).executeTakeFirst();
    if (!warehouse || !warehouse.is_active || warehouse.kind !== 'standard') {
      throw new BusinessRuleError(`Warehouse "${explicit}" can't take sales orders.`, {
        code: 'SALES_ORDER.WAREHOUSE_INVALID',
        params: { id: explicit },
      });
    }
    return warehouse.id;
  }
  const branch = await resolveBranchId(db, { branchId: branchId ?? undefined });
  const candidates = await db
    .selectFrom('warehouses')
    .select('id')
    .where('branch_id', '=', branch)
    .where('is_active', '=', true)
    .where('kind', '=', 'standard')
    .limit(2)
    .execute();
  return candidates.length === 1 ? candidates[0]!.id : null;
}
