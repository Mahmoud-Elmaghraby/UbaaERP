import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { Kysely } from 'kysely';
import { createE2eApp } from './app';
import { authHeader, loginAs, type LoggedInSession } from './auth-helpers';
import { E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD } from './global-setup';
import { createTenantKyselyClient, type TenantDatabase } from '../../src/database/tenant/kysely-client';
import { mustGetTestDatabaseUrl } from '../support/test-tenant';
import { serializeModuleToggles } from './module-toggle-lock';

/**
 * The rep's van, part 1 (migration 0158): a van is a warehouse of kind 'van' held by one sales rep. The rep
 * requests a load (a draft transfer into his van), the storekeeper dispatches it on the existing transfer cycle,
 * the rep confirms receipt — and never reaches another rep's van or the storekeeper's own actions.
 */
describe('Rep vans: load request → dispatch → receipt (e2e)', () => {
  let app: INestApplication;
  let owner: LoggedInSession;
  let db: Kysely<TenantDatabase>;
  const schema = () => process.env.TEST_E2E_TENANT_SCHEMA as string;
  const egp = (minor: string) => ({ amountMinorUnits: minor, currency: 'EGP' });
  const toggleKeys = ['sales.reps', 'sales.vans'];

  beforeAll(async () => {
    app = await createE2eApp();
    owner = await loginAs(app, schema(), E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD);
    db = createTenantKyselyClient(mustGetTestDatabaseUrl(), schema());
  });

  afterAll(async () => {
    await db.destroy();
    await app.close();
  });

  serializeModuleToggles(() => db, toggleKeys);
  // The switches are read at login: set them first.
  beforeEach(async () => {
    await setToggle('sales.reps', true);
    await setToggle('sales.vans', true);
    owner = await loginAs(app, schema(), E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD);
  });

  async function setToggle(key: string, enabled: boolean): Promise<void> {
    await db
      .insertInto('tenant_feature_toggles')
      .values({ feature_key: key, enabled })
      .onConflict((oc) => oc.column('feature_key').doUpdateSet({ enabled }))
      .execute();
  }

  const status = (code: number) => (r: request.Response) => {
    if (r.status !== code) throw new Error(`expected ${code}, got ${r.status}: ${JSON.stringify(r.body)}`);
  };

  async function newUser(s: string, label: string, permissionKeys: string[]): Promise<{ id: string; session: () => Promise<LoggedInSession> }> {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const role = await request(server).post('/roles').set(...auth).send({ name: `${label} ${s}`, permissionKeys }).expect(201);
    const email = `${label}-${s}@e2e.test`;
    const user = await request(server)
      .post('/users')
      .set(...auth)
      .send({ email, password: 'Password12345', fullName: `${label} ${s}`, roleId: role.body.id })
      .expect(201);
    return { id: user.body.id, session: () => loginAs(app, schema(), email, 'Password12345') };
  }

  it('the rep requests, the storekeeper dispatches, the rep receives into his own van only', async () => {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const s = Date.now().toString().slice(-6);

    const main = await request(server).post('/warehouses').set(...auth).send({ code: `VM-${s}`, name: `رئيسي ${s}` }).expect(status(201));
    const van = await request(server)
      .post('/warehouses')
      .set(...auth)
      .send({ code: `VAN-${s}`, name: `عربية ${s}`, kind: 'van', loadFromWarehouseId: main.body.id })
      .expect(status(201));
    expect(van.body).toMatchObject({ kind: 'van', loadFromWarehouseId: main.body.id });
    const otherVan = await request(server)
      .post('/warehouses')
      .set(...auth)
      .send({ code: `VAN2-${s}`, name: `عربية 2 ${s}`, kind: 'van', loadFromWarehouseId: main.body.id })
      .expect(status(201));

    // A van can't be loaded from another van, and a plain warehouse has no load source.
    const badSource = await request(server)
      .post('/warehouses')
      .set(...auth)
      .send({ code: `VAN3-${s}`, name: `عربية 3 ${s}`, kind: 'van', loadFromWarehouseId: van.body.id })
      .expect(422);
    expect(badSource.body.code).toBe('WAREHOUSE.LOAD_FROM_INVALID');

    const product = await request(server).post('/products').set(...auth).send({ code: `VL-${s}`, name: `بسكويت ${s}` }).expect(status(201));
    const variantId = product.body.variants[0].id as string;
    await request(server)
      .post('/stock/movements')
      .set(...auth)
      .send({ productVariantId: variantId, locationId: main.body.defaultLocation.id, movementType: 'in', quantity: 50, unitCost: egp('500') })
      .expect(status(201));

    // The rep: only inventory.van.use, linked to the van.
    const repUser = await newUser(s, 'van-rep', ['inventory.van.use']);
    const rep = await request(server)
      .post('/sales-reps')
      .set(...auth)
      .send({ code: `R-${s}`, name: `مندوب ${s}`, userId: repUser.id, vanWarehouseId: van.body.id })
      .expect(status(201));
    expect(rep.body).toMatchObject({ vanWarehouseId: van.body.id, vanWarehouseName: `عربية ${s}` });

    // One rep per van; a rep's van must be a van.
    const taken = await request(server).post('/sales-reps').set(...auth).send({ code: `R2-${s}`, name: `مندوب 2 ${s}`, vanWarehouseId: van.body.id }).expect(422);
    expect(taken.body.code).toBe('SALES_REP.VAN_TAKEN');
    const notVan = await request(server).post('/sales-reps').set(...auth).send({ code: `R3-${s}`, name: `مندوب 3 ${s}`, vanWarehouseId: main.body.id }).expect(422);
    expect(notVan.body.code).toBe('SALES_REP.VAN_NOT_A_VAN');

    const repSession = await repUser.session();
    const repAuth = authHeader(repSession);
    const myVan = await request(server).get('/van-loads/my-van').set(...repAuth).expect(status(200));
    expect(myVan.body).toMatchObject({ warehouseId: van.body.id, loadFromWarehouseId: main.body.id, salesRepId: rep.body.id });

    // The rep's request: a draft transfer from the van's «load from» warehouse.
    const load = await request(server)
      .post('/van-loads')
      .set(...repAuth)
      .send({ lines: [{ productVariantId: variantId, quantity: 20 }] })
      .expect(status(201));
    expect(load.body).toMatchObject({ status: 'draft', fromWarehouseId: main.body.id, toWarehouseId: van.body.id });
    const edited = await request(server)
      .patch(`/van-loads/${load.body.id}`)
      .set(...repAuth)
      .send({ lines: [{ productVariantId: variantId, quantity: 24 }] })
      .expect(status(200));
    expect(edited.body.lines[0].quantity).toBe(24);

    // The rep can't move goods himself.
    await request(server).post(`/stock-transfers/${load.body.id}/dispatch`).set(...repAuth).expect(403);

    // Another rep's van: its load is invisible to him.
    await request(server).post('/sales-reps').set(...auth).send({ code: `R4-${s}`, name: `مندوب 4 ${s}`, vanWarehouseId: otherVan.body.id }).expect(status(201));
    const foreign = await request(server)
      .post('/van-loads')
      .set(...auth)
      .send({ vanWarehouseId: otherVan.body.id, lines: [{ productVariantId: variantId, quantity: 1 }] })
      .expect(status(201));
    await request(server).get(`/van-loads/${foreign.body.id}`).set(...repAuth).expect(404);
    const repList = await request(server).get('/van-loads').set(...repAuth).expect(status(200));
    expect(repList.body.map((row: { id: string }) => row.id)).toEqual([load.body.id]);
    const staffList = await request(server).get('/van-loads?status=draft').set(...auth).expect(status(200));
    expect(staffList.body.map((row: { id: string }) => row.id)).toEqual(expect.arrayContaining([load.body.id, foreign.body.id]));

    // The storekeeper dispatches; the rep can no longer edit, and confirms 22 of 24 (2 short, written off).
    await request(server).post(`/stock-transfers/${load.body.id}/dispatch`).set(...auth).expect(status(201));
    await request(server).patch(`/van-loads/${load.body.id}`).set(...repAuth).send({ notes: 'x' }).expect(422);
    const lineId = edited.body.lines[0].id as string;
    const received = await request(server)
      .post(`/van-loads/${load.body.id}/receive`)
      .set(...repAuth)
      .send({ lines: [{ lineId, receivedQuantity: 22 }] })
      .expect(status(201));
    expect(received.body.status).toBe('received');

    const vanStock = await request(server).get('/van-loads/my-van/stock').set(...repAuth).expect(status(200));
    expect(vanStock.body.map((level: { productVariantId: string; quantityOnHand: number }) => [level.productVariantId, level.quantityOnHand])).toEqual([[variantId, 22]]);
    // A rep without inventory.costs.view sees no cost.
    expect(vanStock.body[0].averageCost).toBeNull();

    // A van with stock movements keeps its kind.
    const locked = await request(server).patch(`/warehouses/${van.body.id}`).set(...auth).send({ kind: 'standard' }).expect(422);
    expect(locked.body.code).toBe('WAREHOUSE.KIND_LOCKED');

    // A rep user with no van gets a clear refusal.
    const vanless = await newUser(s, 'no-van-rep', ['inventory.van.use']);
    const vanlessAuth = authHeader(await vanless.session());
    const refused = await request(server).post('/van-loads').set(...vanlessAuth).send({ lines: [{ productVariantId: variantId, quantity: 1 }] }).expect(403);
    expect(refused.body.code).toBe('VAN_LOAD.NO_VAN');

    // Switched off: no new requests (reading the history stays allowed, like every switch).
    await setToggle('sales.vans', false);
    const offAuth = authHeader(await repUser.session());
    await request(server).post('/van-loads').set(...offAuth).send({ lines: [{ productVariantId: variantId, quantity: 1 }] }).expect(403);
    await request(server).get('/van-loads').set(...offAuth).expect(status(200));
  });
});
