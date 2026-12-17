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
 * Stock reservation on sales orders (gaps #93 / #35) and «close the rest» (gap #90): a confirmed order reserves what
 * it has not delivered yet in its warehouse; a second order beyond what is left is warned about ('warn'), refused for
 * a clerk ('block') unless the user holds the override right; deliveries and closing release the reservation; a
 * closed order's undelivered rest leaves the customer's credit exposure and can't be delivered any more.
 */
describe('Sales order stock reservation and close (e2e)', () => {
  let app: INestApplication;
  let owner: LoggedInSession;
  let clerk: LoggedInSession;
  let clerkEmail = '';
  let db: Kysely<TenantDatabase>;
  const schema = () => process.env.TEST_E2E_TENANT_SCHEMA as string;
  const egp = (minor: string) => ({ amountMinorUnits: minor, currency: 'EGP' });
  const status = (code: number) => (r: request.Response) => {
    if (r.status !== code) throw new Error(`expected ${code}, got ${r.status}: ${JSON.stringify(r.body)}`);
  };

  beforeAll(async () => {
    app = await createE2eApp();
    owner = await loginAs(app, schema(), E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD);
    db = createTenantKyselyClient(mustGetTestDatabaseUrl(), schema());
    const server = app.getHttpServer();
    const s = Date.now().toString().slice(-7);
    const role = (
      await request(server)
        .post('/roles')
        .set(...authHeader(owner))
        .send({ name: `reservation clerk ${s}`, permissionKeys: ['sales.view', 'sales.view_all', 'sales.create', 'sales.orders.confirm'] })
        .expect(status(201))
    ).body.id as string;
    clerkEmail = `reservation-clerk-${s}@e2e.test`;
    await request(server)
      .post('/users')
      .set(...authHeader(owner))
      .send({ email: clerkEmail, password: 'Password12345', fullName: `clerk ${s}`, roleId: role })
      .expect(status(201));
  });

  serializeModuleToggles(() => db, ['sales.sales_orders', 'sales.deliveries']);
  beforeEach(async () => {
    for (const key of ['sales.sales_orders', 'sales.deliveries']) {
      await db
        .insertInto('tenant_feature_toggles')
        .values({ feature_key: key, enabled: true })
        .onConflict((oc) => oc.column('feature_key').doUpdateSet({ enabled: true }))
        .execute();
    }
    owner = await loginAs(app, schema(), E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD);
    clerk = await loginAs(app, schema(), clerkEmail, 'Password12345');
  });

  afterAll(async () => {
    await request(app.getHttpServer())
      .patch('/app-settings')
      .set(...authHeader(owner))
      .send({ 'sales.stockReservationMode': { reset: true }, 'sales.creditLimitMode': { reset: true } });
    await db.destroy();
    await app.close();
  });

  async function waitForProcessed(eventType: string, entityId: string): Promise<void> {
    for (let i = 0; i < 40; i += 1) {
      const rows = await db.selectFrom('outbox_events').select(['status', 'payload']).where('event_type', '=', eventType).execute();
      const mine = rows.filter((r) => (r.payload as { entityId?: string }).entityId === entityId);
      if (mine.length > 0 && mine.every((r) => r.status === 'processed')) return;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error(`${eventType} for ${entityId} was not processed`);
  }

  /** A new warehouse holding 10 of a new item, and a customer. */
  async function setup() {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const s = `${Date.now().toString().slice(-6)}${Math.floor(Math.random() * 1000)}`;
    const product = (await request(server).post('/products').set(...auth).send({ code: `RS-${s}`, name: `صنف حجز ${s}` }).expect(status(201))).body;
    const variantId = product.variants[0].id as string;
    const warehouse = (await request(server).post('/warehouses').set(...auth).send({ code: `RW-${s}`, name: `مخزن حجز ${s}` }).expect(status(201))).body;
    await request(server)
      .post('/stock/movements')
      .set(...auth)
      .send({ productVariantId: variantId, locationId: warehouse.defaultLocation.id, movementType: 'in', quantity: 10, unitCost: egp('500') })
      .expect(status(201));
    const customerId = (await request(server).post('/customers').set(...auth).send({ name: `عميل حجز ${s}`, defaultCurrency: 'EGP', creditLimitMinorUnits: '100000000' }).expect(status(201))).body
      .id as string;
    const order = async (quantity: number, who: LoggedInSession = owner) =>
      (
        await request(server)
          .post('/sales-orders')
          .set(...authHeader(who))
          .send({ customerId, warehouseId: warehouse.id, lines: [{ productVariantId: variantId, quantity, unitPrice: egp('1000') }] })
          .expect(status(201))
      ).body as { id: string; warehouseId: string; lines: { id: string }[] };
    const availability = async () =>
      (
        await request(server)
          .get(`/stock/availability?warehouseId=${warehouse.id}&variantIds=${variantId}`)
          .set(...auth)
          .expect(status(200))
      ).body[0] as { onHand: number; pending: number; reserved: number; available: number };
    return { server, variantId, warehouseId: warehouse.id as string, customerId, order, availability };
  }

  async function setMode(mode: 'allow' | 'warn' | 'block') {
    await request(app.getHttpServer()).patch('/app-settings').set(...authHeader(owner)).send({ 'sales.stockReservationMode': mode }).expect(status(200));
  }

  it('warn: a confirmed order reserves its rest; the next order sees the shortage but can be confirmed', async () => {
    await setMode('warn');
    const { server, order, availability } = await setup();
    const first = await order(8);
    expect(first.warehouseId).toBeTruthy();
    await request(server).post(`/sales-orders/${first.id}/confirm`).set(...authHeader(owner)).send({}).expect(status(201));
    expect(await availability()).toEqual(expect.objectContaining({ onHand: 10, reserved: 8, available: 2 }));

    const second = await order(5, clerk);
    const check = (await request(server).get(`/sales-orders/${second.id}/limits-check`).set(...authHeader(clerk)).expect(status(200))).body;
    expect(check).toMatchObject({ stockReservationMode: 'warn', warehouseMissing: false, blocked: false, needsConfirmation: true });
    expect(check.stockShortages).toEqual([expect.objectContaining({ requested: 5, available: 2, reserved: 8 })]);
    await request(server).post(`/sales-orders/${second.id}/confirm`).set(...authHeader(clerk)).send({}).expect(status(201));
    expect(await availability()).toEqual(expect.objectContaining({ reserved: 13, available: -3 }));
  });

  it('block: refuses the clerk, lets the override holder through; delivery and close release the reservation', async () => {
    await setMode('block');
    const { server, order, availability, customerId } = await setup();
    const first = await order(8);
    await request(server).post(`/sales-orders/${first.id}/confirm`).set(...authHeader(owner)).send({}).expect(status(201));

    const second = await order(5, clerk);
    const refused = await request(server).post(`/sales-orders/${second.id}/confirm`).set(...authHeader(clerk)).send({});
    expect(refused.status).toBe(422);
    expect(refused.body.code).toBe('SALES_LIMITS.STOCK_NOT_AVAILABLE');
    expect(refused.body.message).toContain('المتاح 2');

    // Delivering 3 of the first order: on hand 7, still reserved 5 of it → 2 available, the clerk is still refused.
    const delivery = (
      await request(server)
        .post('/deliveries')
        .set(...authHeader(owner))
        .send({ salesOrderId: first.id, lines: [{ salesOrderLineId: first.lines[0]!.id, quantityDelivered: 3 }] })
        .expect(status(201))
    ).body;
    expect(delivery.warehouseId).toBe(first.warehouseId);
    await request(server).post(`/deliveries/${delivery.id}/confirm`).set(...authHeader(owner)).expect(status(201));
    await waitForProcessed('sales.delivery.confirmed', delivery.id);
    expect(await availability()).toEqual(expect.objectContaining({ onHand: 7, pending: 0, reserved: 5, available: 2 }));

    // Credit exposure counts the undelivered rest until the order is closed.
    await request(server).patch('/app-settings').set(...authHeader(owner)).send({ 'sales.creditLimitMode': 'warn' }).expect(status(200));
    const before = (await request(server).get(`/customers/${customerId}/credit-check`).set(...authHeader(owner)).expect(status(200))).body;
    expect(before.pendingOrdersMinorUnits).toBe('8000');

    // Close the rest of the first order: the reservation is gone and the clerk's 5 fit.
    await request(server).post(`/sales-orders/${first.id}/close`).set(...authHeader(clerk)).send({ reason: 'x' }).expect(status(403));
    const closed = (
      await request(server).post(`/sales-orders/${first.id}/close`).set(...authHeader(owner)).send({ reason: 'العميل لغى الباقي' }).expect(status(201))
    ).body;
    expect(closed).toMatchObject({ status: 'partially_delivered', closeReason: 'العميل لغى الباقي' });
    expect(closed.closedAt).toBeTruthy();
    expect(await availability()).toEqual(expect.objectContaining({ reserved: 0, available: 7 }));
    const after = (await request(server).get(`/customers/${customerId}/credit-check`).set(...authHeader(owner)).expect(status(200))).body;
    expect(after.pendingOrdersMinorUnits).toBe('3000');

    // No more deliveries on a closed order, and it can't be closed twice.
    const late = await request(server)
      .post('/deliveries')
      .set(...authHeader(owner))
      .send({ salesOrderId: first.id, lines: [{ salesOrderLineId: first.lines[0]!.id, quantityDelivered: 1 }] });
    expect(late.status).toBe(422);
    expect(late.body.code).toBe('SALES_ORDER.CLOSED');
    const again = await request(server).post(`/sales-orders/${first.id}/close`).set(...authHeader(owner)).send({ reason: 'تاني' });
    expect(again.body.code).toBe('SALES_ORDER.ALREADY_CLOSED');

    // Invoicing the closed order: only the 3 delivered are left to bill.
    const invoiceable = (await request(server).get(`/sales-invoices/invoiceable/${first.id}`).set(...authHeader(owner)).expect(status(200))).body;
    expect(invoiceable.lines[0]).toMatchObject({ ordered: 8, delivered: 3, remaining: 3 });

    await request(server).post(`/sales-orders/${second.id}/confirm`).set(...authHeader(clerk)).send({}).expect(status(201));

    // The override holder may confirm past what is available.
    const third = await order(50);
    const check = (await request(server).get(`/sales-orders/${third.id}/limits-check`).set(...authHeader(owner)).expect(status(200))).body;
    expect(check).toMatchObject({ blocked: false, canOverride: true, needsConfirmation: true });
    await request(server).post(`/sales-orders/${third.id}/confirm`).set(...authHeader(owner)).send({}).expect(status(201));
  });

  it('block: an order with no warehouse is refused; a draft delivery stops closing', async () => {
    await setMode('block');
    const { server, variantId, customerId, order } = await setup();
    const noWarehouse = (
      await request(server)
        .post('/sales-orders')
        .set(...authHeader(clerk))
        .send({ customerId, warehouseId: null, lines: [{ productVariantId: variantId, quantity: 1, unitPrice: egp('1000') }] })
        .expect(status(201))
    ).body;
    const refused = await request(server).post(`/sales-orders/${noWarehouse.id}/confirm`).set(...authHeader(clerk)).send({});
    expect(refused.body.code).toBe('SALES_LIMITS.WAREHOUSE_REQUIRED');

    const first = await order(2);
    await request(server).post(`/sales-orders/${first.id}/confirm`).set(...authHeader(owner)).send({}).expect(status(201));
    await request(server)
      .post('/deliveries')
      .set(...authHeader(owner))
      .send({ salesOrderId: first.id, lines: [{ salesOrderLineId: first.lines[0]!.id, quantityDelivered: 1 }] })
      .expect(status(201));
    const blocked = await request(server).post(`/sales-orders/${first.id}/close`).set(...authHeader(owner)).send({ reason: 'باقي' });
    expect(blocked.body.code).toBe('SALES_ORDER.HAS_DRAFT_DELIVERY');
  });

  it('the stock levels list shows what is reserved on the sellable location', async () => {
    await setMode('warn');
    const { server, warehouseId, variantId, order } = await setup();
    const first = await order(4);
    await request(server).post(`/sales-orders/${first.id}/confirm`).set(...authHeader(owner)).send({}).expect(status(201));
    const levels = (await request(server).get(`/stock/levels?warehouseId=${warehouseId}&productVariantId=${variantId}`).set(...authHeader(owner)).expect(status(200))).body;
    expect(levels).toEqual([expect.objectContaining({ quantityOnHand: 10, reserved: 4 })]);
  });
});
