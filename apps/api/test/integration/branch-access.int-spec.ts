import { randomUUID } from 'node:crypto';
import type { CallHandler, ExecutionContext } from '@nestjs/common';
import type { Kysely } from 'kysely';
import { firstValueFrom, of } from 'rxjs';
import type { TenantDatabase } from '../../src/database/tenant/kysely-client';
import { BranchAccessInterceptor } from '../../src/shared/branches/branch-access.interceptor';
import type { JwtAccessPayload } from '../../src/shared/auth/jwt-payload.type';
import type { TenantConnectionManager } from '../../src/shared/tenancy/tenant-connection-manager';
import { mainBranchId, openIntegrationDb, uniqueSuffix } from './tenant-db';

/**
 * Gap #31: a branch-limited user must not reach another branch's stock through a request that names
 * only a location (manual movement), a stock level or a location by id.
 */
describe('BranchAccessInterceptor — places by location (integration, real Postgres)', () => {
  let db: Kysely<TenantDatabase>;
  let interceptor: BranchAccessInterceptor;
  let ownBranch: string;
  let ownLocation: string;
  let otherLocation: string;
  let ownLevel: string;
  let otherLevel: string;

  async function createWarehouse(branchId: string): Promise<{ locationId: string; levelId: string }> {
    const suffix = uniqueSuffix();
    const warehouseId = randomUUID();
    await db
      .insertInto('warehouses')
      .values({ id: warehouseId, name: `WH ${suffix}`, code: `WH-${suffix}`, address: null, branch_id: branchId, is_active: true, custom_fields: '{}' })
      .execute();
    const locationId = randomUUID();
    await db
      .insertInto('warehouse_locations')
      .values({ id: locationId, warehouse_id: warehouseId, code: `L-${suffix}`, name: 'Shelf', is_active: true })
      .execute();
    const unitId = randomUUID();
    await db
      .insertInto('units_of_measure')
      .values({ id: unitId, name: `pc-${suffix}`, symbol: `pc${suffix}`, is_active: true, conversion_factor: '1' })
      .execute();
    const productId = randomUUID();
    await db
      .insertInto('products')
      .values({ id: productId, code: `P-${suffix}`, name: `Product ${suffix}`, unit_of_measure_id: unitId, tracking_type: 'none', item_type: 'stock', is_active: true, track_variants: false })
      .execute();
    const variantId = randomUUID();
    await db.insertInto('product_variants').values({ id: variantId, product_id: productId, sku: `SKU-${suffix}`, is_active: true }).execute();
    const levelId = randomUUID();
    await db
      .insertInto('stock_levels')
      .values({
        id: levelId,
        product_variant_id: variantId,
        warehouse_id: warehouseId,
        location_id: locationId,
        quantity_on_hand: '0',
        reorder_point: null,
        average_cost_amount: '0',
        average_cost_currency: 'EGP',
      })
      .execute();
    return { locationId, levelId };
  }

  function call(method: string, path: string, body?: unknown): Promise<unknown> {
    const user = { sub: randomUUID(), schema: 'test', branchIds: [ownBranch] } as unknown as JwtAccessPayload;
    const request = { user, method, path, body, query: {} };
    const context = {
      getType: () => 'http',
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext;
    const next: CallHandler = { handle: () => of({ ok: true }) };
    return firstValueFrom(interceptor.intercept(context, next));
  }

  const denied = { response: { code: 'BRANCH.ACCESS_DENIED' } };

  beforeAll(async () => {
    db = openIntegrationDb();
    interceptor = new BranchAccessInterceptor({ getClient: () => db } as unknown as TenantConnectionManager);
    const suffix = uniqueSuffix();
    ownBranch = randomUUID();
    await db
      .insertInto('branches')
      .values({ id: ownBranch, name: `Branch ${suffix}`, code: `BR-${suffix}`, address: null, is_active: true, custom_fields: '{}' })
      .execute();
    ({ locationId: ownLocation, levelId: ownLevel } = await createWarehouse(ownBranch));
    ({ locationId: otherLocation, levelId: otherLevel } = await createWarehouse(await mainBranchId(db)));
  });

  afterAll(async () => {
    await db.destroy();
  });

  it('a manual movement in one of the user’s locations passes', async () => {
    await expect(call('POST', '/stock/movements', { locationId: ownLocation, quantity: 1 })).resolves.toEqual({ ok: true });
  });

  it('a manual movement naming another branch’s location is refused', async () => {
    await expect(call('POST', '/stock/movements', { locationId: otherLocation, quantity: 1 })).rejects.toMatchObject(denied);
  });

  it('a transfer may send to another branch’s location, but not take from one', async () => {
    await expect(
      call('POST', '/stock-transfers', { fromLocationId: ownLocation, toLocationId: otherLocation }),
    ).resolves.toEqual({ ok: true });
    await expect(
      call('POST', '/stock-transfers', { fromLocationId: otherLocation, toLocationId: ownLocation }),
    ).rejects.toMatchObject(denied);
  });

  it('a stock level’s reorder point is editable only in the user’s branch', async () => {
    await expect(call('PATCH', `/stock/levels/${ownLevel}/reorder-point`, { reorderPoint: 5 })).resolves.toEqual({ ok: true });
    await expect(call('PATCH', `/stock/levels/${otherLevel}/reorder-point`, { reorderPoint: 5 })).rejects.toMatchObject(denied);
  });

  it('a location is editable / deletable only in the user’s branch', async () => {
    await expect(call('PATCH', `/warehouses/locations/${ownLocation}`, { name: 'x' })).resolves.toEqual({ ok: true });
    await expect(call('PATCH', `/warehouses/locations/${otherLocation}`, { name: 'x' })).rejects.toMatchObject(denied);
    await expect(call('DELETE', `/warehouses/locations/${otherLocation}`)).rejects.toMatchObject(denied);
  });

  it('a filter by another branch’s location is refused', async () => {
    const user = { sub: randomUUID(), schema: 'test', branchIds: [ownBranch] } as unknown as JwtAccessPayload;
    const request = { user, method: 'GET', path: '/stock/movements', query: { locationId: otherLocation } };
    const context = { getType: () => 'http', switchToHttp: () => ({ getRequest: () => request }) } as unknown as ExecutionContext;
    await expect(firstValueFrom(interceptor.intercept(context, { handle: () => of([]) }))).rejects.toMatchObject(denied);
  });

  it('an unknown location falls through to the handler (404 there)', async () => {
    await expect(call('POST', '/stock/movements', { locationId: randomUUID() })).resolves.toEqual({ ok: true });
  });
});
