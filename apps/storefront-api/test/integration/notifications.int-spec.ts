import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { PrismaClient } from '../../src/database/public/prisma-client';
import type { FakeConnector } from '../../src/modules/connectors/fake/fake-connector';
import { createStaffUser } from '../../src/modules/customers/infrastructure/create-staff.command';
import { NotificationDispatchService } from '../../src/modules/notifications/application/notification-dispatch.service';
import { OrderPushService } from '../../src/modules/orders/application/order-push.service';
import { addSourceCustomer, createAppWithFakeConnectors, egp } from '../support/fake-storefront-app';
import type { FakePushSender } from '../support/fake-push-sender';
import { provisionTestStorefront, type TestStorefront } from '../support/storefront-tenant';

/**
 * Tier A3: a status change queues a notification in the same transaction; the dispatcher sends it to every phone the
 * customer is signed in on through Expo Push, retries when Expo is down, drops devices that are gone, and never sends
 * one customer's orders to a phone another customer now uses.
 */
const prisma = new PrismaClient();
let app: INestApplication;
let sf: TestStorefront;
let fake: FakeConnector;
let push: FakePushSender;
let dispatch: NotificationDispatchService;
let staff: string;
let line: { itemId: string; variantId: string; unitId: string };
const http = () => request(app.getHttpServer());
const H = () => ({ 'x-storefront-tenant': sf.slug });
const tenant = () => ({ id: sf.id, slug: sf.slug, schemaName: sf.schemaName });
const TOKEN_A = 'ExponentPushToken[aaaaaaaaaaaaaaaaaaaaaa]';
const TOKEN_B = 'ExponentPushToken[bbbbbbbbbbbbbbbbbbbbbb]';

async function invite(phone: string, sourceCustomerId: string, deviceId: string) {
  const branchId = (await http().get('/panel/v1/branches').set(H()).auth(staff, { type: 'bearer' }).expect(200)).body[0].id;
  addSourceCustomer(fake, sourceCustomerId);
  const inv = await http().post('/panel/v1/customers/invites').set(H()).auth(staff, { type: 'bearer' }).send({ phone, name: 'Owner', shopName: null, sourceCustomerId, defaultBranchId: branchId }).expect(201);
  return (await http().post('/app/v1/auth/accept-invite').set(H()).send({ phone, inviteCode: inv.body.inviteCode, password: 'customer-pass', deviceId }).expect(200)).body.accessToken as string;
}
const login = async (phone: string, deviceId: string) =>
  (await http().post('/app/v1/auth/login').set(H()).send({ phone, password: 'customer-pass', deviceId }).expect(200)).body.accessToken as string;
const setToken = (access: string, token: string | null) => http().put('/app/v1/me/push-token').set(H()).auth(access, { type: 'bearer' }).send({ token });

/** Places an order and lets the push worker take it to the source: status "received", one notification queued. */
async function placeReceived(access: string): Promise<{ id: string; number: string }> {
  const res = await http().post('/app/v1/orders').set(H()).set('Idempotency-Key', randomUUID()).auth(access, { type: 'bearer' }).send({ lines: [{ ...line, quantity: 1 }], notes: null }).expect(201);
  await app.get(OrderPushService).pushDue(tenant());
  return { id: res.body.id, number: res.body.number };
}
const outbox = (orderId: string) => sf.db.selectFrom('notification_outbox').selectAll().where('order_id', '=', orderId).execute();

beforeAll(async () => {
  process.env.STOREFRONT_AUTH_THROTTLE_LIMIT = '1000';
  sf = await provisionTestStorefront(prisma);
  await createStaffUser(sf.db, { email: 'staff@x.test', name: 'Staff', password: 'staff-password-1' });
  const created = await createAppWithFakeConnectors();
  app = created.app;
  push = created.push;
  dispatch = app.get(NotificationDispatchService);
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
  staff = (await http().post('/panel/v1/auth/login').set(H()).send({ email: 'staff@x.test', password: 'staff-password-1' }).expect(200)).body.accessToken;
  await http().post('/panel/v1/catalog/sync').set(H()).auth(staff, { type: 'bearer' }).expect(200);
});

afterAll(async () => {
  await app.close();
  await sf.drop();
  await prisma.$disconnect();
  delete process.env.STOREFRONT_AUTH_THROTTLE_LIMIT;
});

beforeEach(() => {
  push.sent = [];
  push.ticketFor.clear();
  push.receiptFor.clear();
  push.failNext = 0;
});

describe('order-status notifications', () => {
  let alice: string;
  let alicePhone2: string;

  beforeAll(async () => {
    alice = await invite('01000000001', 'c-alice', 'device-alice-1');
    alicePhone2 = await login('01000000001', 'device-alice-2');
    const item = (await http().get('/app/v1/catalog').set(H()).auth(alice, { type: 'bearer' }).expect(200)).body.items[0];
    line = { itemId: item.id, variantId: item.variantId, unitId: item.units[0].id };
  });

  it('accepts only an Expo push token', async () => {
    await setToken(alice, 'not-a-token').expect(400);
    await setToken(alice, TOKEN_A).expect(204);
    await setToken(alicePhone2, TOKEN_B).expect(204);
    await http().put('/app/v1/me/push-token').set(H()).send({ token: TOKEN_A }).expect(401);
  });

  it('queues one notification per status change, and sends it to each of the customer\'s phones', async () => {
    const order = await placeReceived(alice);
    expect((await outbox(order.id)).map((r) => [r.status, r.state])).toEqual([['received', 'pending']]);

    expect(await dispatch.dispatchDue(tenant())).toMatchObject({ sent: 1 });
    expect(push.sent.map((m) => m.to).sort()).toEqual([TOKEN_A, TOKEN_B]);
    expect(push.sent[0]).toMatchObject({
      title: `طلب ${order.number}`,
      body: 'طلبك وصل للمحل وهيراجعه.',
      data: { type: 'order_status', orderId: order.id, status: 'received' },
      channelId: 'order-status',
    });
    expect((await outbox(order.id))[0]).toMatchObject({ state: 'sent', attempts: 1 });
    expect(await sf.db.selectFrom('push_tickets').select('push_token').execute()).toHaveLength(2);
    expect(await dispatch.dispatchDue(tenant())).toMatchObject({ sent: 0 }); // never twice
  });

  it('retries with back-off when Expo is down', async () => {
    const order = await placeReceived(alice);
    push.failNext = 1;
    expect(await dispatch.dispatchDue(tenant())).toMatchObject({ retried: 1 });
    const [row] = await outbox(order.id);
    expect(row).toMatchObject({ state: 'pending', attempts: 1, last_error: expect.stringContaining('503') });
    expect(row.next_attempt_at.getTime()).toBeGreaterThan(Date.now());

    await sf.db.updateTable('notification_outbox').set({ next_attempt_at: new Date() }).where('id', '=', row.id).execute();
    expect(await dispatch.dispatchDue(tenant())).toMatchObject({ sent: 1 });
  });

  it('drops a device Expo says is gone, at send and from a later receipt', async () => {
    push.ticketFor.set(TOKEN_B, { status: 'error', message: 'gone', details: { error: 'DeviceNotRegistered' } });
    await placeReceived(alice);
    expect(await dispatch.dispatchDue(tenant())).toMatchObject({ sent: 1 });
    const tokens = () => sf.db.selectFrom('customer_sessions').select('push_token').where('push_token', 'is not', null).execute();
    expect((await tokens()).map((t) => t.push_token)).toEqual([TOKEN_A]);

    const tickets = await sf.db.selectFrom('push_tickets').selectAll().where('push_token', '=', TOKEN_A).execute();
    await sf.db.updateTable('push_tickets').set({ created_at: new Date(Date.now() - 20 * 60_000) }).execute();
    for (const t of tickets) push.receiptFor.set(t.ticket_id, { status: 'error', message: 'gone', details: { error: 'DeviceNotRegistered' } });
    expect(await dispatch.checkReceipts(tenant())).toMatchObject({ dropped: 1 });
    expect(await tokens()).toEqual([]);
    expect(await sf.db.selectFrom('push_tickets').select('ticket_id').where('ticket_id', 'in', tickets.map((t) => t.ticket_id)).execute()).toEqual([]);
  });

  it('skips when no phone is registered, and drops one too old to be useful', async () => {
    const none = await placeReceived(alice);
    expect(await dispatch.dispatchDue(tenant())).toMatchObject({ skipped: 1 });
    expect((await outbox(none.id))[0]).toMatchObject({ state: 'skipped', last_error: 'no_device' });

    await setToken(alice, TOKEN_A).expect(204);
    const old = await placeReceived(alice);
    await sf.db.updateTable('notification_outbox').set({ created_at: new Date(Date.now() - 7 * 3600_000) }).where('order_id', '=', old.id).execute();
    expect(await dispatch.dispatchDue(tenant())).toMatchObject({ skipped: 1 });
    expect((await outbox(old.id))[0]).toMatchObject({ state: 'skipped', last_error: 'expired' });
    expect(push.sent).toEqual([]);
  });

  it("moves the token when another customer signs in on the same phone; signing out stops it", async () => {
    await setToken(alice, TOKEN_A).expect(204);
    const bob = await invite('01000000002', 'c-bob', 'device-alice-1');
    await setToken(bob, TOKEN_A).expect(204);
    await placeReceived(alice);
    expect(await dispatch.dispatchDue(tenant())).toMatchObject({ skipped: 1 }); // Alice's phone is Bob's now

    const bobOrder = await placeReceived(bob);
    expect(await dispatch.dispatchDue(tenant())).toMatchObject({ sent: 1 });
    expect(push.sent.map((m) => [m.to, m.data.orderId])).toEqual([[TOKEN_A, bobOrder.id]]);

    await http().post('/app/v1/me/logout').set(H()).auth(bob, { type: 'bearer' }).expect(204);
    await placeReceived(alice); // queue something for Alice only; Bob is signed out
    push.sent = [];
    await dispatch.dispatchDue(tenant());
    expect(push.sent).toEqual([]);
  });

  it('a null token stops notifications for this phone', async () => {
    await setToken(alicePhone2, TOKEN_B).expect(204);
    await setToken(alicePhone2, null).expect(204);
    await placeReceived(alice);
    expect(await dispatch.dispatchDue(tenant())).toMatchObject({ skipped: 1 });
  });
});
