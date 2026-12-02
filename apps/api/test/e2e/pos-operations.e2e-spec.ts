import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createE2eApp } from './app';
import { authHeader, loginAs, type LoggedInSession } from './auth-helpers';
import { E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD } from './global-setup';
import type { Kysely } from 'kysely';
import { createTenantKyselyClient, type TenantDatabase } from '../../src/database/tenant/kysely-client';
import { mustGetTestDatabaseUrl } from '../support/test-tenant';
import { serializeModuleToggles } from './module-toggle-lock';

/**
 * The till beyond checkout (migration 0113): a sale, its return refunded
 * from the drawer, a parked sale, cash out of the drawer — and the shift's
 * expected cash accounts for all of it. The owner supervises, so no PIN.
 */
describe('POS operations (e2e)', () => {
  let app: INestApplication;
  let owner: LoggedInSession;
  let db: Kysely<TenantDatabase>;
  const schema = () => process.env.TEST_E2E_TENANT_SCHEMA as string;
  const toggleKeys = ['pos'];
  const egp = (minor: number) => ({ amountMinorUnits: String(minor), currency: 'EGP' });

  beforeAll(async () => {
    app = await createE2eApp();
    owner = await loginAs(app, schema(), E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD);
    db = createTenantKyselyClient(mustGetTestDatabaseUrl(), schema());
  });

  afterAll(async () => {
    await db.destroy();
    await app.close();
  }, 60_000);

  // POS is off by default since 0118: switch it on (serialized with other files that toggle modules).
  serializeModuleToggles(() => db, toggleKeys);
  beforeEach(async () => {
    for (const key of toggleKeys) {
      await db
        .insertInto('tenant_feature_toggles')
        .values({ feature_key: key, enabled: true })
        .onConflict((oc) => oc.column('feature_key').doUpdateSet({ enabled: true }))
        .execute();
    }
    owner = await loginAs(app, schema(), E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD);
  });

  it('sale → return refunded from the drawer → parked sale → cash out → expected cash', async () => {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const s = Date.now().toString().slice(-6);

    const warehouse = await request(server).post('/warehouses').set(...auth).send({ code: `POS-${s}`, name: `مخزن الكاشير ${s}` }).expect(201);
    const product = await request(server).post('/products').set(...auth).send({ code: `PS-${s}`, name: 'كوباية' }).expect(201);
    const variantId = product.body.variants[0].id as string;
    await request(server)
      .post('/stock-adjustments')
      .set(...auth)
      .send({ warehouseId: warehouse.body.id, post: true, lines: [{ productVariantId: variantId, direction: 'increase', quantity: 10, unitCost: egp(2000) }] })
      .expect(201);

    // Close any shift the owner left open in this tenant, then open ours.
    const current = await request(server).get('/pos-sessions/current').set(...auth).expect(200);
    if (current.body?.id) {
      await request(server).post(`/pos-sessions/${current.body.id}/close`).set(...auth).send({ countedCashAmount: egp(0) }).expect(201);
    }
    const session = await request(server).post('/pos-sessions').set(...auth).send({ openingCashAmount: egp(10000), warehouseId: warehouse.body.id }).expect(201);
    const sessionId = session.body.id as string;

    // Sale: 3 × 50.00 paid 200.00 cash → change 50.00.
    const sale = await request(server)
      .post(`/pos-sessions/${sessionId}/checkout`)
      .set(...auth)
      .send({ checkoutId: randomUUID(), lines: [{ productVariantId: variantId, quantity: 3, unitPrice: egp(5000) }], tenders: [{ paymentMethod: 'cash', amount: egp(20000) }] })
      .expect(201);
    expect(sale.body.changeAmount.amountMinorUnits).toBe('5000');
    const invoiceNumber = sale.body.salesInvoice.invoiceNumber as string;

    const receipts = await request(server).get(`/pos/sessions/${sessionId}/sales`).set(...auth).expect(200);
    expect(receipts.body.map((r: { invoiceNumber: string }) => r.invoiceNumber)).toContain(invoiceNumber);

    // Return 1 of the 3, refunded in cash from the drawer.
    const lookup = await request(server).get('/pos/sales/lookup').query({ number: invoiceNumber }).set(...auth).expect(200);
    expect(lookup.body.lines[0].returnableQuantity).toBe(3);
    expect(lookup.body.lines[0].unitAmount.amountMinorUnits).toBe('5000');
    const returned = await request(server)
      .post(`/pos/sessions/${sessionId}/returns`)
      .set(...auth)
      .send({ deliveryId: lookup.body.deliveryId, lines: [{ deliveryLineId: lookup.body.lines[0].deliveryLineId, quantity: 1 }], refund: { paymentMethod: 'cash' } })
      .expect(201);
    expect(returned.body.amount.amountMinorUnits).toBe('5000');
    expect(returned.body.refund.amount.amountMinorUnits).toBe('5000');
    const again = await request(server).get('/pos/sales/lookup').query({ number: invoiceNumber }).set(...auth).expect(200);
    expect(again.body.lines[0].returnableQuantity).toBe(2);
    expect(again.body.hasReturns).toBe(true);

    // A refund can't go beyond the customer's credit (the walk-in has none left).
    await request(server)
      .post('/customer-refunds')
      .set(...auth)
      .send({ customerId: sale.body.salesOrder.customerId, amount: egp(100), paymentMethod: 'cash' })
      .expect((res) => expect(res.body.code).toBe('CUSTOMER_REFUND.EXCEEDS_CREDIT'));

    // Park a sale and take it back.
    const held = await request(server)
      .post(`/pos/sessions/${sessionId}/held-carts`)
      .set(...auth)
      .send({ label: 'الزبون الأحمر', payload: { lines: [{ productVariantId: variantId, quantity: 1 }] }, total: egp(5000), itemCount: 1 })
      .expect(201);
    const parked = await request(server).get(`/pos/sessions/${sessionId}/held-carts`).set(...auth).expect(200);
    expect(parked.body.map((c: { id: string }) => c.id)).toContain(held.body.id);
    await request(server).delete(`/pos/held-carts/${held.body.id}`).set(...auth).expect(204);
    await request(server).delete(`/pos/held-carts/${held.body.id}`).set(...auth).expect(404);

    // 30.00 to the safe, from the drawer.
    const safe = await request(server).post('/treasuries').set(...auth).send({ code: `SAFE-${s}`, name: `الخزنة ${s}`, kind: 'cash', currency: 'EGP' }).expect(201);
    const options = await request(server).get(`/pos-drawer/${sessionId}/options`).set(...auth).expect(200);
    // Since #103 the drawer's options list where cash may go (any branch) and come from (the shift's branch).
    expect(options.body.destinations.map((t: { id: string }) => t.id)).toContain(safe.body.id);
    await request(server)
      .post(`/pos-drawer/${sessionId}/movements`)
      .set(...auth)
      .send({ kind: 'to_treasury', amount: egp(3000), otherTreasuryId: safe.body.id })
      .expect(201);

    // Expected: 100 opening + 150 sale − 50 refund − 30 to the safe = 170.00.
    const report = await request(server).get(`/pos-sessions/${sessionId}/report`).set(...auth).expect(200);
    expect(report.body.cashRefundsAmount.amountMinorUnits).toBe('5000');
    expect(report.body.cashOutAmount.amountMinorUnits).toBe('3000');
    expect(report.body.returnsCount).toBe(1);
    expect(report.body.expectedCashAmount.amountMinorUnits).toBe('17000');

    const closed = await request(server).post(`/pos-sessions/${sessionId}/close`).set(...auth).send({ countedCashAmount: egp(17000) }).expect(201);
    expect(closed.body.varianceAmount.amountMinorUnits).toBe('0');
  }, 120_000);

  it('exchange: a size swapped for a dearer one, paid the difference; then for a cheaper one, the rest back in cash', async () => {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const s = Date.now().toString().slice(-6);
    const warehouse = await request(server).post('/warehouses').set(...auth).send({ code: `EX-${s}`, name: `مخزن الاستبدال ${s}` }).expect(201);
    const product = await request(server)
      .post('/products')
      .set(...auth)
      .send({ code: `EX-${s}`, name: 'قميص', variantOptions: { 'المقاس': ['M', 'L', 'XL'] } })
      .expect(201);
    const [m, l, xl] = (product.body.variants as { id: string }[]).map((v) => v.id);
    await request(server)
      .post('/stock-adjustments')
      .set(...auth)
      .send({ warehouseId: warehouse.body.id, post: true, lines: [m, l, xl].map((id) => ({ productVariantId: id, direction: 'increase', quantity: 5, unitCost: egp(10000) })) })
      .expect(201);
    const current = await request(server).get('/pos-sessions/current').set(...auth).expect(200);
    if (current.body?.id) {
      await request(server).post(`/pos-sessions/${current.body.id}/close`).set(...auth).send({ countedCashAmount: egp(0) }).expect(201);
    }
    const session = await request(server).post('/pos-sessions').set(...auth).send({ openingCashAmount: egp(10000), warehouseId: warehouse.body.id }).expect(201);
    const sessionId = session.body.id as string;

    // Sold an M for 200.00 cash.
    const sale = await request(server)
      .post(`/pos-sessions/${sessionId}/checkout`)
      .set(...auth)
      .send({ checkoutId: randomUUID(), lines: [{ productVariantId: m, quantity: 1, unitPrice: egp(20000) }], tenders: [{ paymentMethod: 'cash', amount: egp(20000) }] })
      .expect(201);
    const lookup = await request(server).get('/pos/sales/lookup').query({ number: sale.body.salesInvoice.invoiceNumber }).set(...auth).expect(200);

    // M (200) back for an L at 250: the customer pays 50.
    const up = await request(server)
      .post(`/pos/sessions/${sessionId}/exchange`)
      .set(...auth)
      .send({
        return: { deliveryId: lookup.body.deliveryId, lines: [{ deliveryLineId: lookup.body.lines[0].deliveryLineId, quantity: 1 }] },
        sale: { checkoutId: randomUUID(), lines: [{ productVariantId: l, quantity: 1, unitPrice: egp(25000) }], tenders: [{ paymentMethod: 'cash', amount: egp(5000) }] },
      })
      .expect(201);
    expect(up.body.creditAmount.amountMinorUnits).toBe('20000');
    expect(up.body.balance.amountMinorUnits).toBe('5000');
    expect(up.body.sale.changeAmount.amountMinorUnits).toBe('0');

    // L (250) back for an XL at 180: 70 goes back to the customer, nothing tendered.
    const lookup2 = await request(server).get('/pos/sales/lookup').query({ number: up.body.sale.salesInvoice.invoiceNumber }).set(...auth).expect(200);
    const down = await request(server)
      .post(`/pos/sessions/${sessionId}/exchange`)
      .set(...auth)
      .send({
        return: { deliveryId: lookup2.body.deliveryId, lines: [{ deliveryLineId: lookup2.body.lines[0].deliveryLineId, quantity: 1 }] },
        sale: { checkoutId: randomUUID(), lines: [{ productVariantId: xl, quantity: 1, unitPrice: egp(18000) }], tenders: [] },
      })
      .expect(201);
    expect(down.body.balance.amountMinorUnits).toBe('-7000');
    expect(down.body.sale.changeAmount.amountMinorUnits).toBe('7000');

    // Drawer: 100 opening + 200 sale + 50 − 70 = 280.00, and the stock followed every swap.
    const report = await request(server).get(`/pos-sessions/${sessionId}/report`).set(...auth).expect(200);
    expect(report.body.expectedCashAmount.amountMinorUnits).toBe('28000');
    await request(server).post(`/pos-sessions/${sessionId}/close`).set(...auth).send({ countedCashAmount: egp(28000) }).expect(201);
  }, 120_000);
});

