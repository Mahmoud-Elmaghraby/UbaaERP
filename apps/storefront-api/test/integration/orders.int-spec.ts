import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { PrismaClient } from '../../src/database/public/prisma-client';
import type { FakeConnector } from '../../src/modules/connectors/fake/fake-connector';
import { createStaffUser } from '../../src/modules/customers/infrastructure/create-staff.command';
import { OrderPushService } from '../../src/modules/orders/application/order-push.service';
import { WebhookInboxService } from '../../src/modules/webhooks/webhook-inbox.service';
import { addSourceCustomer, createAppWithFakeConnectors, egp } from '../support/fake-storefront-app';
import { provisionTestStorefront, type TestStorefront } from '../support/storefront-tenant';

/**
 * End-to-end: placing orders (idempotent, priced by the server), the push worker into the source with retries, the
 * signed webhook inbox (deduplicated) and the status history — and that a customer only ever reaches their own
 * orders (plan §2.4, §4.5, §5; step 6).
 */
const prisma = new PrismaClient();
let app: INestApplication;
let sf: TestStorefront;
let fake: FakeConnector;
let push: OrderPushService;
let inbox: WebhookInboxService;
let staff: string;
let alice: string;
let bob: string;
let line: { itemId: string; variantId: string; unitId: string };
const http = () => request(app.getHttpServer());
const H = () => ({ 'x-storefront-tenant': sf.slug });
const tenant = () => ({ id: sf.id, slug: sf.slug, schemaName: sf.schemaName });

async function customerToken(phone: string, sourceCustomerId: string) {
  const branchId = (await http().get('/panel/v1/branches').set(H()).auth(staff, { type: 'bearer' }).expect(200)).body[0].id;
  const inv = await http().post('/panel/v1/customers/invites').set(H()).auth(staff, { type: 'bearer' }).send({ phone, name: 'Owner', shopName: null, sourceCustomerId, defaultBranchId: branchId }).expect(201);
  return (await http().post('/app/v1/auth/accept-invite').set(H()).send({ phone, inviteCode: inv.body.inviteCode, password: 'customer-pass', deviceId: 'device-0001' }).expect(200)).body.accessToken as string;
}

const place = (token: string, key: string, quantity = 2) =>
  http().post('/app/v1/orders').set(H()).set('Idempotency-Key', key).auth(token, { type: 'bearer' }).send({ lines: [{ ...line, quantity }], notes: 'ring twice' });

function webhook(order: { sourceOrderId: string; number: string }, state: string, invoiced = false, eventId = randomUUID()) {
  return http()
    .post(`/webhooks/v1/${sf.slug}`)
    .set('x-fake-signature', fake.webhookSecret)
    .send({ eventId, type: 'sales.sales_order.confirmed', occurredAt: new Date().toISOString(), order: { ...order, state, invoiced } });
}

beforeAll(async () => {
  process.env.STOREFRONT_AUTH_THROTTLE_LIMIT = '1000';
  sf = await provisionTestStorefront(prisma);
  await createStaffUser(sf.db, { email: 'staff@x.test', name: 'Staff', password: 'staff-password-1' });
  const created = await createAppWithFakeConnectors();
  app = created.app;
  push = app.get(OrderPushService);
  inbox = app.get(WebhookInboxService);
  fake = created.fakeFor(sf.schemaName);
  fake.branches = [{ sourceId: 'b-main', name: 'Main', active: true }];
  fake.items = [
    {
      sourceId: 'p-bar',
      categorySourceId: null,
      name: 'Bar',
      description: null,
      imageUrl: null,
      active: true,
      units: [{ sourceUnitId: 'u-carton', name: 'carton', factor: 24, isDefault: true }],
      variants: [{ sourceId: 'v-bar', name: 'Bar', sku: null, barcode: null, attributes: {}, active: true }],
      updatedAt: new Date(),
    },
  ];
  fake.prices.set('__default__', [{ variantSourceId: 'v-bar', sourceUnitId: 'u-carton', price: egp(22050) }]);
  addSourceCustomer(fake, 'c-alice');
  addSourceCustomer(fake, 'c-bob');
  staff = (await http().post('/panel/v1/auth/login').set(H()).send({ email: 'staff@x.test', password: 'staff-password-1' }).expect(200)).body.accessToken;
  await http().post('/panel/v1/catalog/sync').set(H()).auth(staff, { type: 'bearer' }).expect(200);
  alice = await customerToken('01000000001', 'c-alice');
  bob = await customerToken('01000000002', 'c-bob');
  const item = (await http().get('/app/v1/catalog').set(H()).auth(alice, { type: 'bearer' }).expect(200)).body.items[0];
  line = { itemId: item.id, variantId: item.variantId, unitId: item.units[0].id };
});

afterAll(async () => {
  await app.close();
  await sf.drop();
  await prisma.$disconnect();
  delete process.env.STOREFRONT_AUTH_THROTTLE_LIMIT;
});

describe('placing an order', () => {
  it('prices it on the server, and the same Idempotency-Key never creates a second order', async () => {
    const first = await place(alice, 'key-0000001').expect(201);
    expect(first.body).toMatchObject({ status: 'submitted', total: { amountMinorUnits: '44100', currency: 'EGP' }, notes: 'ring twice' });
    expect(first.body.number).toMatch(/^SF-\d{6}$/);
    expect(first.body.history.map((h: { status: string }) => h.status)).toEqual(['submitted']);

    const again = await place(alice, 'key-0000001', 99).expect(200);
    expect(again.body.id).toBe(first.body.id);
    const [a, b] = await Promise.all([place(alice, 'key-0000002'), place(alice, 'key-0000002')]);
    expect(a.body.id).toBe(b.body.id);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
  });

  it('requires an Idempotency-Key and refuses a cart that no longer prices', async () => {
    await http().post('/app/v1/orders').set(H()).auth(alice, { type: 'bearer' }).send({ lines: [{ ...line, quantity: 1 }] }).expect(400);
    const changed = await http()
      .post('/app/v1/orders')
      .set(H())
      .set('Idempotency-Key', 'key-0000003')
      .auth(alice, { type: 'bearer' })
      .send({ lines: [{ ...line, unitId: randomUUID(), quantity: 1 }] })
      .expect(409);
    expect(changed.body.code).toBe('cart_changed');
    expect(changed.body.quote.unavailable).toHaveLength(1);
  });

  it("keeps each customer's orders private, even with the same key", async () => {
    const mine = await place(alice, 'shared-key-1').expect(201);
    const theirs = await place(bob, 'shared-key-1').expect(201);
    expect(theirs.body.id).not.toBe(mine.body.id);
    await http().get(`/app/v1/orders/${mine.body.id}`).set(H()).auth(bob, { type: 'bearer' }).expect(404);
    await http().post(`/app/v1/orders/${mine.body.id}/reorder`).set(H()).auth(bob, { type: 'bearer' }).expect(404);
    const bobs = await http().get('/app/v1/orders').set(H()).auth(bob, { type: 'bearer' }).expect(200);
    expect(bobs.body).toEqual({ orders: [expect.objectContaining({ id: theirs.body.id })], nextCursor: null });
  });

  it('reorder returns a fresh quote of the same lines', async () => {
    const order = await place(alice, 'key-0000004', 3).expect(201);
    fake.prices.set('__default__', [{ variantSourceId: 'v-bar', sourceUnitId: 'u-carton', price: egp(23000) }]);
    await http().post('/panel/v1/catalog/sync').set(H()).auth(staff, { type: 'bearer' }).expect(200);
    const quote = await http().post(`/app/v1/orders/${order.body.id}/reorder`).set(H()).auth(alice, { type: 'bearer' }).expect(200);
    expect(quote.body.total.amountMinorUnits).toBe('69000');
    // The placed order keeps the price the customer saw.
    const kept = await http().get(`/app/v1/orders/${order.body.id}`).set(H()).auth(alice, { type: 'bearer' }).expect(200);
    expect(kept.body.total.amountMinorUnits).toBe('66150');
  });
  it('lists the customer own orders newest first, a page at a time', async () => {
    const pageOf = async (query: Record<string, string | number>) => (await http().get('/app/v1/orders').query(query).set(H()).auth(alice, { type: 'bearer' }).expect(200)).body as { orders: { id: string; createdAt: string }[]; nextCursor: string | null };
    const all = (await pageOf({ limit: 50 })).orders;
    expect(all.length).toBeGreaterThan(2);
    const walked: string[] = [];
    let cursor: string | null = null;
    do {
      const p = await pageOf({ limit: 2, ...(cursor ? { cursor } : {}) });
      expect(p.orders.length).toBeLessThanOrEqual(2);
      walked.push(...p.orders.map((o) => o.id));
      cursor = p.nextCursor;
    } while (cursor);
    expect(walked).toEqual(all.map((o) => o.id));
    const times = all.map((o) => Date.parse(o.createdAt));
    expect(times).toEqual([...times].sort((a, b) => b - a));
    await http().get('/app/v1/orders').query({ limit: 51 }).set(H()).auth(alice, { type: 'bearer' }).expect(400);
    await http().get('/app/v1/orders').query({ cursor: '-1' }).set(H()).auth(alice, { type: 'bearer' }).expect(400);
  });
});

describe('push to the source', () => {
  it('sends every pending order once, keyed by the order id, and records "received"', async () => {
    const result = await push.pushDue(tenant());
    expect(result.failed).toBe(0);
    expect(fake.orders.size).toBe(result.sent);
    const sent = [...fake.orders.values()][0];
    expect(sent.order).toMatchObject({ sourceCustomerId: expect.stringMatching(/^c-(alice|bob)$/), branchSourceId: 'b-main', notes: 'ring twice' });
    expect(sent.order.lines).toEqual([{ variantSourceId: 'v-bar', sourceUnitId: 'u-carton', quantity: expect.any(Number), note: null }]);
    // The source got the order id as its idempotency key and the storefront number as the reference.
    const row = await sf.db.selectFrom('orders').select(['id', 'number']).where('source_order_id', '=', [...fake.orders.keys()][0]).executeTakeFirstOrThrow();
    expect(sent.idempotencyKey).toBe(row.id);
    expect(sent.order.number).toBe(row.number);
    expect(await push.pushDue(tenant())).toEqual({ sent: 0, retried: 0, failed: 0 });

    const orders = await http().get('/app/v1/orders').set(H()).auth(alice, { type: 'bearer' }).expect(200);
    const detail = await http().get(`/app/v1/orders/${orders.body.orders.at(-1).id}`).set(H()).auth(alice, { type: 'bearer' }).expect(200);
    expect(detail.body.status).toBe('received');
    expect(detail.body.sourceOrderNumber).toMatch(/^SO-/);
    expect(detail.body.history.map((h: { status: string }) => h.status)).toEqual(['submitted', 'received']);
  });

  it('retries with back-off when the source is down, and marks failed after a refusal', async () => {
    const o = await place(alice, 'key-retry-01').expect(201);
    fake.failNext(1);
    expect(await push.pushDue(tenant())).toEqual({ sent: 0, retried: 1, failed: 0 });
    const row = await sf.db.selectFrom('orders').select(['push_state', 'push_attempts', 'next_push_at', 'last_push_error']).where('id', '=', o.body.id).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ push_state: 'pending', push_attempts: 1, last_push_error: 'fake failure' });
    expect(row.next_push_at.getTime()).toBeGreaterThan(Date.now() + 20_000);

    // Due again: it goes through.
    await sf.db.updateTable('orders').set({ next_push_at: new Date(Date.now() - 1000) }).where('id', '=', o.body.id).execute();
    expect((await push.pushDue(tenant())).sent).toBe(1);

    const refused = await place(alice, 'key-refused-1').expect(201);
    fake.failNext(1, false);
    expect((await push.pushDue(tenant())).failed).toBe(1);
    const failed = await http().get('/panel/v1/orders?pushState=failed').set(H()).auth(staff, { type: 'bearer' }).expect(200);
    expect(failed.body.map((x: { id: string }) => x.id)).toEqual([refused.body.id]);
    await http().post(`/panel/v1/orders/${refused.body.id}/retry-push`).set(H()).auth(staff, { type: 'bearer' }).expect(204);
    expect((await push.pushDue(tenant())).sent).toBe(1);
    await http().post(`/panel/v1/orders/${refused.body.id}/retry-push`).set(H()).auth(staff, { type: 'bearer' }).expect(409);
  });
});

describe('status webhooks', () => {
  async function pushedOrder(key: string) {
    const o = await place(alice, key).expect(201);
    await push.pushDue(tenant());
    const row = await sf.db.selectFrom('orders').select(['source_order_id', 'source_order_number']).where('id', '=', o.body.id).executeTakeFirstOrThrow();
    return { id: o.body.id as string, source: { sourceOrderId: row.source_order_id!, number: row.source_order_number! } };
  }
  const status = async (id: string) => (await http().get(`/app/v1/orders/${id}`).set(H()).auth(alice, { type: 'bearer' }).expect(200)).body;

  it('applies verified events, once each, moving only forward', async () => {
    const o = await pushedOrder('key-hook-001');
    const eventId = randomUUID();
    expect((await webhook(o.source, 'confirmed', false, eventId).expect(200)).body).toEqual({ duplicate: false });
    expect((await webhook(o.source, 'confirmed', false, eventId).expect(200)).body).toEqual({ duplicate: true });
    await webhook(o.source, 'fully_delivered').expect(200);
    await webhook(o.source, 'confirmed').expect(200); // late, older event
    await webhook(o.source, 'fully_delivered', true).expect(200);
    const s = await status(o.id);
    expect(s.status).toBe('invoiced');
    expect(s.history.map((h: { status: string }) => h.status)).toEqual(['submitted', 'received', 'accepted', 'delivered', 'invoiced']);
  });

  it('refuses a bad signature and an unknown client', async () => {
    const o = await pushedOrder('key-hook-002');
    await http().post(`/webhooks/v1/${sf.slug}`).set('x-fake-signature', 'wrong').send({ eventId: randomUUID(), order: o.source }).expect(401);
    await http().post('/webhooks/v1/no-such-client').set('x-fake-signature', fake.webhookSecret).send({}).expect(401);
    expect((await status(o.id)).status).toBe('received');
  });

  it('keeps an event that came before its order was linked, and applies it later', async () => {
    const early = { sourceOrderId: randomUUID(), number: 'SO-early' };
    await webhook(early, 'cancelled').expect(200);
    const o = await place(alice, 'key-hook-003').expect(201);
    await sf.db.updateTable('orders').set({ source_order_id: early.sourceOrderId, source_order_number: early.number, push_state: 'sent', status: 'received' }).where('id', '=', o.body.id).execute();
    expect(await inbox.processPending(tenant())).toBe(1);
    expect((await status(o.body.id)).status).toBe('cancelled');
  });
});

describe('shop rules at checkout (minimum order, credit limit, overdue invoices)', () => {
  let carol: string;
  const quote = (quantity: number) =>
    http().post('/app/v1/orders/quote').set(H()).auth(carol, { type: 'bearer' }).send({ lines: [{ ...line, quantity }] }).expect(200);
  const rules = (patch: Partial<{ mode: 'off' | 'warn' | 'block'; overdueMode: 'off' | 'warn' | 'block'; overdueCount: number }>) => {
    const c = fake.customers.get('c-carol')!;
    c.credit = { ...c.credit, ...patch };
  };

  beforeAll(async () => {
    addSourceCustomer(fake, 'c-carol');
    carol = await customerToken('01000000003', 'c-carol');
    fake.prices.set('__default__', [{ variantSourceId: 'v-bar', sourceUnitId: 'u-carton', price: egp(10000) }]);
    await http().post('/panel/v1/catalog/sync').set(H()).auth(staff, { type: 'bearer' }).expect(200);
  });

  it('quotes the minimum order and refuses a cart below it', async () => {
    fake.customers.get('c-carol')!.minimumOrder = egp(25000);
    const q = await quote(2);
    expect(q.body.minimumOrder).toEqual({ amountMinorUnits: '25000', currency: 'EGP' });
    expect(q.body.checks).toMatchObject({ belowMinimum: true, blocked: true, creditMode: 'off', creditLimit: null, availableCredit: null });
    const refused = await place(carol, 'carol-min-1', 2).expect(409);
    expect(refused.body.code).toBe('checkout_blocked');
    expect(refused.body.quote.checks.belowMinimum).toBe(true);
    await place(carol, 'carol-min-2', 3).expect(201);
    fake.customers.get('c-carol')!.minimumOrder = null;
  });

  it('counts unconfirmed app orders against the limit; warn lets it through, block refuses', async () => {
    const c = fake.customers.get('c-carol')!;
    c.creditLimit = egp(100000);
    c.balance = egp(20000);
    c.credit.committed = egp(10000);
    rules({ mode: 'warn' });
    // 30,000 owed or committed + the 30,000 order placed above = 40,000 left.
    const q = await quote(5);
    expect(q.body.checks).toMatchObject({ availableCredit: { amountMinorUnits: '40000', currency: 'EGP' }, overLimit: true, blocked: false });
    expect((await quote(4)).body.checks.overLimit).toBe(false);
    await place(carol, 'carol-credit-1', 5).expect(201);

    rules({ mode: 'block' });
    const refused = await place(carol, 'carol-credit-2', 1).expect(409); // -10,000 left now
    expect(refused.body.quote.checks).toMatchObject({ availableCredit: { amountMinorUnits: '-10000' }, overLimit: true, blocked: true });
    rules({ mode: 'off' });
    await place(carol, 'carol-credit-3', 1).expect(201);
  });

  it('applies the overdue-invoice rule', async () => {
    rules({ overdueMode: 'warn', overdueCount: 2 });
    expect((await quote(1)).body.checks).toMatchObject({ hasOverdue: true, overdueCount: 2, blocked: false });
    rules({ overdueMode: 'block' });
    expect((await place(carol, 'carol-overdue-1', 1).expect(409)).body.code).toBe('checkout_blocked');
    rules({ overdueMode: 'off', overdueCount: 0 });
  });

  it('takes the order as a draft when the source cannot be reached (staff check at confirm)', async () => {
    rules({ mode: 'block' });
    fake.failNext(1);
    await place(carol, 'carol-down-1', 1).expect(201);
    fake.failNext(1);
    expect((await quote(1)).body.checks).toBeNull();
    rules({ mode: 'off' });
  });
});

describe("an order's invoices", () => {
  it('lists them live from the source once the order is there; only to its own customer', async () => {
    const order = await place(alice, 'inv-order-1', 1).expect(201);
    const invoices = () => http().get(`/app/v1/orders/${order.body.id}/invoices`).set(H()).auth(alice, { type: 'bearer' });
    expect((await invoices().expect(200)).body).toEqual([]); // not in the source yet
    await push.pushDue(tenant());
    const { source_order_id } = await sf.db.selectFrom('orders').select('source_order_id').where('id', '=', order.body.id).executeTakeFirstOrThrow();
    fake.orderInvoices.set(source_order_id!, [
      { sourceInvoiceId: 'inv-9', number: 'INV-9', invoiceDate: '2026-12-01', dueDate: null, total: egp(10000), outstanding: egp(0), overdueDays: 0 },
    ]);
    expect((await invoices().expect(200)).body).toEqual([
      { id: 'inv-9', number: 'INV-9', invoiceDate: '2026-12-01', dueDate: null, total: { amountMinorUnits: '10000', currency: 'EGP' }, outstanding: { amountMinorUnits: '0', currency: 'EGP' }, overdueDays: 0 },
    ]);
    await http().get(`/app/v1/orders/${order.body.id}/invoices`).set(H()).auth(bob, { type: 'bearer' }).expect(404);
  });
});
