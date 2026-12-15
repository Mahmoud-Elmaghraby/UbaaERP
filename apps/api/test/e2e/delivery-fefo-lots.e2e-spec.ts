import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { Kysely } from 'kysely';
import { createE2eApp } from './app';
import { authHeader, loginAs, type LoggedInSession } from './auth-helpers';
import { E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD } from './global-setup';
import { createTenantKyselyClient, type TenantDatabase } from '../../src/database/tenant/kysely-client';
import { mustGetTestDatabaseUrl } from '../support/test-tenant';
import { serializeModuleToggles } from './module-toggle-lock';
import { DeliveryStockListener } from '../../src/modules/inventory/infrastructure/events/delivery-stock.listener';

/**
 * FEFO lots written on the delivery (gap #85): a tracked line with no lots picked takes its lots when the delivery is
 * confirmed — soonest expiry first, never an expired lot, leaving out what earlier deliveries still waiting in the
 * outbox will take — and Inventory moves exactly those. The same for the delivery a direct sales invoice makes, whose
 * print can show them (setting 'sales.invoiceShowLots').
 */
describe('FEFO lots on the delivery (e2e)', () => {
  let app: INestApplication;
  let owner: LoggedInSession;
  let db: Kysely<TenantDatabase>;
  const schema = () => process.env.TEST_E2E_TENANT_SCHEMA as string;
  const egp = (minor: string) => ({ amountMinorUnits: minor, currency: 'EGP' });
  const toggleKeys = ['purchases.purchase_orders', 'purchases.goods_receipts', 'sales.sales_orders', 'sales.deliveries'];

  beforeAll(async () => {
    app = await createE2eApp();
    owner = await loginAs(app, schema(), E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD);
    db = createTenantKyselyClient(mustGetTestDatabaseUrl(), schema());
    await request(app.getHttpServer()).get('/accounting-settings').set(...authHeader(owner)).expect(200);
  });

  afterAll(async () => {
    await db.destroy();
    await app.close();
  });

  serializeModuleToggles(() => db, toggleKeys);
  beforeEach(async () => {
    owner = await loginAs(app, schema(), E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD);
  });

  async function setToggle(key: string, enabled: boolean): Promise<void> {
    await db
      .insertInto('tenant_feature_toggles')
      .values({ feature_key: key, enabled })
      .onConflict((oc) => oc.column('feature_key').doUpdateSet({ enabled }))
      .execute();
  }

  async function waitForProcessed(eventType: string, entityId: string): Promise<void> {
    for (let i = 0; i < 40; i += 1) {
      const rows = await db.selectFrom('outbox_events').select(['status', 'payload']).where('event_type', '=', eventType).execute();
      const mine = rows.filter((r) => (r.payload as { entityId?: string }).entityId === entityId);
      if (mine.length > 0 && mine.every((r) => r.status === 'processed')) return;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error(`${eventType} for ${entityId} was not processed`);
  }

  async function lotOnHand(variantId: string, lotNumber: string): Promise<number> {
    const rows = await db
      .selectFrom('stock_lot_levels as l')
      .innerJoin('stock_lots as s', 's.id', 'l.stock_lot_id')
      .select('l.quantity_on_hand')
      .where('s.product_variant_id', '=', variantId)
      .where('s.lot_number', '=', lotNumber)
      .execute();
    return rows.reduce((sum, row) => sum + Number(row.quantity_on_hand), 0);
  }

  /** A lot-tracked item with three lots in a new warehouse: A (soonest), B (later), X (expired). */
  async function stockedItem(prefix: string) {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const s = `${prefix}${Date.now().toString().slice(-6)}`;
    const supplier = await request(server).post('/suppliers').set(...auth).send({ name: `مورد دفعات ${s}`, defaultCurrency: 'EGP' }).expect(201);
    const product = await request(server).post('/products').set(...auth).send({ code: `FL-${s}`, name: `حلاوة ${s}`, trackingType: 'lot' }).expect(201);
    const warehouse = await request(server).post('/warehouses').set(...auth).send({ code: `FW-${s}`, name: `مخزن دفعات ${s}` }).expect(201);
    const variantId = product.body.variants[0].id as string;
    // Stock in through a direct purchase invoice (orders and receipts off), lot by lot.
    await setToggle('purchases.purchase_orders', false);
    await setToggle('purchases.goods_receipts', false);
    const invoice = await request(server)
      .post('/purchase-invoices')
      .set(...auth)
      .send({
        supplierId: supplier.body.id,
        warehouseId: warehouse.body.id,
        invoiceDate: '2026-11-01',
        directLines: [
          {
            productVariantId: variantId,
            quantityInvoiced: 19,
            unitPrice: egp('1000'),
            taxRuleIds: [],
            lots: [
              { lotNumber: `X-${s}`, expiryDate: '2026-01-31', quantity: 5 },
              { lotNumber: `B-${s}`, expiryDate: '2027-06-30', quantity: 10 },
              { lotNumber: `A-${s}`, expiryDate: '2027-01-31', quantity: 4 },
            ],
          },
        ],
      })
      .expect(201);
    await request(server).post(`/purchase-invoices/${invoice.body.id}/post`).set(...auth).expect(201);
    const receipt = await db.selectFrom('goods_receipts').select('id').where('source_purchase_invoice_id', '=', invoice.body.id).executeTakeFirstOrThrow();
    await waitForProcessed('purchases.goods_receipt.confirmed', receipt.id);
    const customer = await request(server).post('/customers').set(...auth).send({ name: `عميل دفعات ${s}`, defaultCurrency: 'EGP' }).expect(201);
    return { s, variantId, warehouseId: warehouse.body.id as string, customerId: customer.body.id as string };
  }

  it('orders and deliveries on: confirmed deliveries carry their FEFO lots, the second one after the first\'s', async () => {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const { s, variantId, warehouseId, customerId } = await stockedItem('D');
    await setToggle('sales.sales_orders', true);
    await setToggle('sales.deliveries', true);

    const order = await request(server)
      .post('/sales-orders')
      .set(...auth)
      .send({ customerId, lines: [{ productVariantId: variantId, quantity: 9, unitPrice: egp('2000') }] })
      .expect(201);
    await request(server).post(`/sales-orders/${order.body.id}/confirm`).set(...auth).expect(201);
    const orderLineId = order.body.lines[0].id as string;

    const deliver = async (quantity: number) => {
      const delivery = await request(server)
        .post('/deliveries')
        .set(...auth)
        .send({ salesOrderId: order.body.id, warehouseId, lines: [{ salesOrderLineId: orderLineId, quantityDelivered: quantity }] })
        .expect(201);
      expect(delivery.body.lines[0].lots).toEqual([]);
      const confirmed = await request(server).post(`/deliveries/${delivery.body.id}/confirm`).set(...auth);
      expect({ status: confirmed.status, body: confirmed.status === 201 ? null : confirmed.body }).toEqual({ status: 201, body: null });
      return delivery.body.id as string;
    };

    // 6: all of A (soonest, 4), then 2 of B; the expired X is never taken.
    const first = await deliver(6);
    // Straight away, before the first one's stock movement has run: 3 more come from B, not from A again.
    const second = await deliver(3);
    const lotsOf = async (id: string) => (await request(server).get(`/deliveries/${id}`).set(...auth).expect(200)).body.lines[0].lots;
    expect(await lotsOf(first)).toEqual([
      { lotNumber: `A-${s}`, quantity: 4 },
      { lotNumber: `B-${s}`, quantity: 2 },
    ]);
    expect(await lotsOf(second)).toEqual([{ lotNumber: `B-${s}`, quantity: 3 }]);

    // Inventory moved exactly those lots.
    await waitForProcessed('sales.delivery.confirmed', first);
    await waitForProcessed('sales.delivery.confirmed', second);
    expect(await lotOnHand(variantId, `A-${s}`)).toBe(0);
    expect(await lotOnHand(variantId, `B-${s}`)).toBe(5);
    expect(await lotOnHand(variantId, `X-${s}`)).toBe(5);

    // The delivery print shows them with their expiry.
    const print = await request(server).get(`/print/delivery/${first}`).set(...auth).expect(200);
    expect(JSON.stringify(print.body)).toContain(`A-${s}`);
    expect(JSON.stringify(print.body)).toContain('2027-01-31');
  });

  it('a box line split over two lots moves whole pieces: no dust left in the lots (simulation 2026-12-02)', async () => {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const { s, variantId, warehouseId, customerId } = await stockedItem('U');
    await setToggle('sales.sales_orders', true);
    await setToggle('sales.deliveries', true);
    const productId = (await db.selectFrom('product_variants').select('product_id').where('id', '=', variantId).executeTakeFirstOrThrow()).product_id;
    const box = await request(server).post('/units-of-measure').set(...auth).send({ name: `علبة 3 ${s}`, symbol: `ع3${s}` }).expect(201);
    await request(server).put(`/products/${productId}/units`).set(...auth).send({ units: [{ unitOfMeasureId: box.body.id, factor: 3 }] }).expect(200);

    const order = await request(server)
      .post('/sales-orders')
      .set(...auth)
      .send({ customerId, lines: [{ productVariantId: variantId, unitOfMeasureId: box.body.id, quantity: 2, unitPrice: egp('6000') }] })
      .expect(201);
    await request(server).post(`/sales-orders/${order.body.id}/confirm`).set(...auth).expect(201);
    const delivery = await request(server)
      .post('/deliveries')
      .set(...auth)
      .send({ salesOrderId: order.body.id, warehouseId, lines: [{ salesOrderLineId: order.body.lines[0].id, quantityDelivered: 2 }] })
      .expect(201);
    await request(server).post(`/deliveries/${delivery.body.id}/confirm`).set(...auth).expect(201);

    // 2 boxes = 6 pieces: all 4 of A (1.3333 boxes on the line) and 2 of B — exactly, not 3.9999 + 2.0001.
    await waitForProcessed('sales.delivery.confirmed', delivery.body.id);
    expect(await lotOnHand(variantId, `A-${s}`)).toBe(0);
    expect(await lotOnHand(variantId, `B-${s}`)).toBe(8);
  });

  it('a direct sales invoice (orders and deliveries off): its own delivery carries the lots, and the invoice print shows them when set', async () => {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const { s, variantId, warehouseId, customerId } = await stockedItem('I');
    await setToggle('sales.sales_orders', false);
    await setToggle('sales.deliveries', false);

    const invoice = await request(server)
      .post('/sales-invoices')
      .set(...auth)
      .send({ customerId, warehouseId, invoiceDate: '2026-11-05', directLines: [{ productVariantId: variantId, quantity: 5, unitPrice: egp('2000') }] });
    expect({ status: invoice.status, body: invoice.status === 201 ? null : invoice.body }).toEqual({ status: 201, body: null });
    const posted = await request(server).post(`/sales-invoices/${invoice.body.id}/post`).set(...auth);
    expect({ status: posted.status, body: posted.status === 201 ? null : posted.body }).toEqual({ status: 201, body: null });

    const delivery = await db
      .selectFrom('deliveries as d')
      .innerJoin('delivery_lines as l', 'l.delivery_id', 'd.id')
      .select(['d.id', 'd.status', 'l.lot_allocations'])
      .where('d.source_sales_invoice_id', '=', invoice.body.id)
      .executeTakeFirstOrThrow();
    expect(delivery.status).toBe('confirmed');
    expect(delivery.lot_allocations).toEqual([
      { lotNumber: `A-${s}`, quantity: 4 },
      { lotNumber: `B-${s}`, quantity: 1 },
    ]);

    // Off by default: the invoice print has no lots.
    const plain = await request(server).get(`/print/sales_invoice/${invoice.body.id}`).set(...auth).expect(200);
    expect(JSON.stringify(plain.body)).not.toContain(`A-${s}`);
    await request(server).patch('/app-settings').set(...auth).send({ 'sales.invoiceShowLots': true }).expect(200);
    try {
      const withLots = await request(server).get(`/print/sales_invoice/${invoice.body.id}`).set(...auth).expect(200);
      expect(JSON.stringify(withLots.body)).toContain(`A-${s}`);
      expect(JSON.stringify(withLots.body)).toContain('2027-01-31');
    } finally {
      await request(server).patch('/app-settings').set(...auth).send({ 'sales.invoiceShowLots': { reset: true } }).expect(200);
    }
  });

  it('a planned lot emptied before the outbox runs: the shortfall leaves from the next FEFO lot and the delivery says so; hand-picked lots are still exact (Alomda evaluation, 2026-12-15)', async () => {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const { s, variantId, warehouseId, customerId } = await stockedItem('R');
    await setToggle('sales.sales_orders', true);
    await setToggle('sales.deliveries', true);
    const order = await request(server)
      .post('/sales-orders')
      .set(...auth)
      .send({ customerId, lines: [{ productVariantId: variantId, quantity: 7, unitPrice: egp('2000') }] })
      .expect(201);
    await request(server).post(`/sales-orders/${order.body.id}/confirm`).set(...auth).expect(201);
    const orderLineId = order.body.lines[0].id as string;
    const draft = async (quantity: number) =>
      (
        await request(server)
          .post('/deliveries')
          .set(...auth)
          .send({ salesOrderId: order.body.id, warehouseId, lines: [{ salesOrderLineId: orderLineId, quantityDelivered: quantity }] })
          .expect(201)
      ).body as { id: string; lines: { id: string }[] };

    // All of A (4) leaves with a first delivery.
    const first = await draft(4);
    await request(server).post(`/deliveries/${first.id}/confirm`).set(...auth).expect(201);
    await waitForProcessed('sales.delivery.confirmed', first.id);
    expect(await lotOnHand(variantId, `A-${s}`)).toBe(0);

    // A second delivery whose confirm had planned 3 of A, applied only now that A is empty (in real use: a transfer
    // took A in the seconds between the confirm and the outbox).
    const second = await draft(3);
    const listener = app.get(DeliveryStockListener);
    const event = (entityId: string, lineId: string, lotsAuto: boolean) => ({
      schema: schema(),
      entityType: 'delivery',
      entityId,
      action: 'confirmed',
      actorUserId: null,
      occurredAt: new Date(),
      metadata: {
        salesOrderId: order.body.id,
        warehouseId,
        deliveryDate: null,
        lines: [{ deliveryLineId: lineId, productVariantId: variantId, quantity: 3, lots: [{ lotNumber: `A-${s}`, quantity: 3 }], lotsAuto }],
      },
    });
    await listener.handle(event(second.id, second.lines[0]!.id, true));
    expect(await lotOnHand(variantId, `A-${s}`)).toBe(0);
    expect(await lotOnHand(variantId, `B-${s}`)).toBe(7);
    await waitForProcessed('inventory.delivery_lots.replanned', second.id);
    const line = await db.selectFrom('delivery_lines').select('lot_allocations').where('id', '=', second.lines[0]!.id).executeTakeFirstOrThrow();
    expect(line.lot_allocations).toEqual([{ lotNumber: `B-${s}`, quantity: 3 }]);

    // The same lots typed by a user are a demand, not a preference: refused, nothing moves.
    const picked = await draft(3);
    await expect(listener.handle(event(picked.id, picked.lines[0]!.id, false))).rejects.toMatchObject({
      code: 'STOCK_MOVEMENT.INSUFFICIENT_LOT_STOCK',
    });
    expect(await lotOnHand(variantId, `B-${s}`)).toBe(7);
  });
});
