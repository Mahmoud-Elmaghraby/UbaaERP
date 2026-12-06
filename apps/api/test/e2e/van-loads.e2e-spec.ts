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
  const toggleKeys = ['sales.reps', 'sales.vans', 'sales.sales_orders', 'sales.deliveries'];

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
    // Part 2: a van sale is made on the spot even when orders and deliveries are switched on.
    await setToggle('sales.sales_orders', true);
    await setToggle('sales.deliveries', true);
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

  async function waitForProcessed(eventType: string, entityId: string): Promise<void> {
    for (let i = 0; i < 60; i += 1) {
      const rows = await db.selectFrom('outbox_events').select(['status', 'payload']).where('event_type', '=', eventType).execute();
      const mine = rows.filter((r) => (r.payload as { entityId?: string }).entityId === entityId);
      if (mine.length > 0 && mine.every((r) => r.status === 'processed')) return;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error(`${eventType} for ${entityId} was not processed`);
  }

  async function onHandByLocation(variantId: string, warehouseId: string): Promise<Record<string, number>> {
    const rows = await db
      .selectFrom('stock_levels as l')
      .innerJoin('warehouse_locations as w', 'w.id', 'l.location_id')
      .select(['w.code', 'l.quantity_on_hand'])
      .where('l.product_variant_id', '=', variantId)
      .where('w.warehouse_id', '=', warehouseId)
      .execute();
    return Object.fromEntries(rows.filter((r) => Number(r.quantity_on_hand) !== 0).map((r) => [r.code, Number(r.quantity_on_hand)]));
  }

  it('part 2: the rep sells from his van on the spot, collects part with the invoice into his own box, returns go back to the van', async () => {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const s = Date.now().toString().slice(-6);
    const branches = (await request(server).get('/branches').set(...auth).expect(200)).body as { id: string; isMain: boolean }[];
    const hq = branches.find((b) => b.isMain)!.id;

    const main = await request(server).post('/warehouses').set(...auth).send({ code: `SM-${s}`, name: `رئيسي بيع ${s}` }).expect(status(201));
    const van = await request(server)
      .post('/warehouses')
      .set(...auth)
      .send({ code: `SV-${s}`, name: `عربية بيع ${s}`, kind: 'van', loadFromWarehouseId: main.body.id })
      .expect(status(201));
    const product = await request(server).post('/products').set(...auth).send({ code: `SP-${s}`, name: `شوكولاتة ${s}` }).expect(status(201));
    const variantId = product.body.variants[0].id as string;
    await request(server)
      .post('/stock/movements')
      .set(...auth)
      .send({ productVariantId: variantId, locationId: main.body.defaultLocation.id, movementType: 'in', quantity: 30, unitCost: egp('1000') })
      .expect(status(201));
    const box = (
      await request(server)
        .post('/treasuries')
        .set(...auth)
        .send({ code: `RB-${s}`, name: `عهدة مندوب ${s}`, kind: 'cash', currency: 'EGP', branchId: hq })
        .expect(status(201))
    ).body.id as string;

    // The van rep: sells, posts and collects — own records only.
    const repUser = await newUser(s, 'van-seller', [
      'sales.view',
      'sales.create',
      'sales.invoices.post',
      'sales.payments.post',
      'inventory.products.view',
      'inventory.van.use',
    ]);
    const rep = await request(server)
      .post('/sales-reps')
      .set(...auth)
      .send({ code: `SR-${s}`, name: `مندوب بيع ${s}`, userId: repUser.id, vanWarehouseId: van.body.id })
      .expect(status(201));
    const customer = await request(server)
      .post('/customers')
      .set(...auth)
      .send({ name: `بقالة ${s}`, defaultCurrency: 'EGP', salesRepId: rep.body.id })
      .expect(status(201));

    // Load 20 onto the van.
    const load = await request(server)
      .post('/van-loads')
      .set(...auth)
      .send({ vanWarehouseId: van.body.id, lines: [{ productVariantId: variantId, quantity: 20 }] })
      .expect(status(201));
    await request(server).post(`/stock-transfers/${load.body.id}/dispatch`).set(...auth).expect(status(201));
    await request(server).post(`/van-loads/${load.body.id}/receive`).set(...auth).send({}).expect(status(201));
    expect(await onHandByLocation(variantId, van.body.id)).toEqual({ DEFAULT: 20 });

    // With orders and deliveries on, the rep still invoices on the spot from his van (no warehouse given = his van).
    const repAuth = authHeader(await repUser.session());
    const first = await request(server)
      .post('/sales-invoices')
      .set(...repAuth)
      .send({
        customerId: customer.body.id,
        invoiceDate: '2026-11-30',
        directLines: [{ productVariantId: variantId, quantity: 5, unitPrice: egp('2000'), taxRuleIds: [] }],
      })
      .expect(status(201));

    // Without a box of his own the van's cash has nowhere to go, and the invoice stays a draft.
    const noBox = await request(server)
      .post(`/sales-invoices/${first.body.id}/post`)
      .set(...repAuth)
      .send({ collect: { amount: egp('6000'), paymentMethod: 'cash' } })
      .expect(422);
    expect(noBox.body.code).toBe('VAN_SALE.NO_REP_BOX');
    expect((await request(server).get(`/sales-invoices/${first.body.id}`).set(...repAuth).expect(200)).body.status).toBe('draft');

    await request(server)
      .put(`/users/${repUser.id}/treasury-access`)
      .set(...auth)
      .send({ treasuries: [{ treasuryId: box, canDeposit: true, canWithdraw: false }], defaultTreasuryId: box })
      .expect(status(200));
    const repAuth2 = authHeader(await repUser.session());

    // Not from the main warehouse: a van rep sells directly only from his van.
    const wrong = await request(server)
      .post('/sales-invoices')
      .set(...repAuth2)
      .send({
        customerId: customer.body.id,
        warehouseId: main.body.id,
        directLines: [{ productVariantId: variantId, quantity: 1, unitPrice: egp('2000'), taxRuleIds: [] }],
      })
      .expect(422);
    expect(wrong.body.code).toBe('VAN_SALE.OWN_VAN_ONLY');

    // More than the total is refused; 60.00 of 100.00 collected now, the rest on account.
    const over = await request(server)
      .post(`/sales-invoices/${first.body.id}/post`)
      .set(...repAuth2)
      .send({ collect: { amount: egp('10001'), paymentMethod: 'cash' } })
      .expect(422);
    expect(over.body.code).toBe('COLLECT_NOW.MORE_THAN_TOTAL');
    const posted = await request(server)
      .post(`/sales-invoices/${first.body.id}/post`)
      .set(...repAuth2)
      .send({ collect: { amount: egp('6000'), paymentMethod: 'cash' } })
      .expect(status(201));
    expect(posted.body).toMatchObject({ status: 'posted', salesRepId: rep.body.id });

    const delivery = await db
      .selectFrom('deliveries as d')
      .innerJoin('delivery_lines as l', 'l.delivery_id', 'd.id')
      .select(['d.id as delivery_id', 'd.warehouse_id', 'd.status', 'l.id as line_id'])
      .where('d.source_sales_invoice_id', '=', first.body.id)
      .executeTakeFirstOrThrow();
    expect({ warehouse: delivery.warehouse_id, status: delivery.status }).toEqual({ warehouse: van.body.id, status: 'confirmed' });
    await waitForProcessed('sales.delivery.confirmed', delivery.delivery_id);
    expect(await onHandByLocation(variantId, van.body.id)).toEqual({ DEFAULT: 15 });

    const receipt = await db
      .selectFrom('payment_allocations as a')
      .innerJoin('payments_received as p', 'p.id', 'a.payment_received_id')
      .select(['p.status', 'p.treasury_id', 'p.amount_amount', 'p.payment_method', 'a.allocated_amount_amount'])
      .where('a.sales_invoice_id', '=', first.body.id)
      .executeTakeFirstOrThrow();
    expect(receipt).toEqual({ status: 'posted', treasury_id: box, amount_amount: '6000', payment_method: 'cash', allocated_amount_amount: '6000' });
    await waitForProcessed('sales.sales_invoice.posted', first.body.id);

    // A sellable return goes back on the van; a damaged one to the van's damaged location.
    const back = async (quantity: number, condition: string) => {
      const created = await request(server)
        .post('/sales-returns')
        .set(...auth)
        .send({ deliveryId: delivery.delivery_id, returnDate: '2026-11-30', lines: [{ deliveryLineId: delivery.line_id, quantityReturned: quantity, condition }] })
        .expect(status(201));
      await request(server).post(`/sales-returns/${created.body.id}/confirm`).set(...auth).expect(status(201));
      await waitForProcessed('sales.sales_return.confirmed', created.body.id);
    };
    await back(1, 'sellable');
    await back(1, 'damaged');
    expect(await onHandByLocation(variantId, van.body.id)).toEqual({ DEFAULT: 16, DAMAGED: 1 });

    // The rep's own stock screen tells the damaged row apart and lists it after the sellable one (W6).
    const mine = await request(server).get('/van-loads/my-van/stock').set(...repAuth2).expect(status(200));
    expect(mine.body.map((level: { quantityOnHand: number; damaged: boolean }) => [level.quantityOnHand, level.damaged])).toEqual([
      [16, false],
      [1, true],
    ]);

    // An office user may sell from the van too — it counts for the van's rep, never another.
    const other = await request(server).post('/sales-reps').set(...auth).send({ code: `SO-${s}`, name: `آخر ${s}` }).expect(status(201));
    const mismatch = await request(server)
      .post('/sales-invoices')
      .set(...auth)
      .send({
        customerId: customer.body.id,
        warehouseId: van.body.id,
        salesRepId: other.body.id,
        directLines: [{ productVariantId: variantId, quantity: 1, unitPrice: egp('2000'), taxRuleIds: [] }],
      })
      .expect(422);
    expect(mismatch.body.code).toBe('VAN_SALE.REP_MISMATCH');
  });
});
