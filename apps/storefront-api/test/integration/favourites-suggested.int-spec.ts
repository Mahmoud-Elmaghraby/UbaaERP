import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { PrismaClient } from '../../src/database/public/prisma-client';
import type { FakeConnector } from '../../src/modules/connectors/fake/fake-connector';
import { createStaffUser } from '../../src/modules/customers/infrastructure/create-staff.command';
import { addSourceCustomer, createAppWithFakeConnectors, egp } from '../support/fake-storefront-app';
import { provisionTestStorefront, type TestStorefront } from '../support/storefront-tenant';

/**
 * Tier A5: favourites kept on the server per customer, and "your usual order" built from the customer's own past
 * orders, priced now. Each customer only ever reaches their own.
 */
const prisma = new PrismaClient();
let app: INestApplication;
let sf: TestStorefront;
let fake: FakeConnector;
let staff: string;
let alice: string;
let bob: string;
let lines: Record<'bar' | 'tea', { itemId: string; variantId: string; unitId: string }>;
const http = () => request(app.getHttpServer());
const H = () => ({ 'x-storefront-tenant': sf.slug });
const DAY = 86_400_000;

async function customerToken(phone: string, sourceCustomerId: string) {
  const branchId = (await http().get('/panel/v1/branches').set(H()).auth(staff, { type: 'bearer' }).expect(200)).body[0].id;
  const inv = await http().post('/panel/v1/customers/invites').set(H()).auth(staff, { type: 'bearer' }).send({ phone, name: 'Owner', shopName: null, sourceCustomerId, defaultBranchId: branchId }).expect(201);
  return (await http().post('/app/v1/auth/accept-invite').set(H()).send({ phone, inviteCode: inv.body.inviteCode, password: 'customer-pass', deviceId: 'device-0001' }).expect(200)).body.accessToken as string;
}

/** Places an order, then moves it back in time (the history is what the suggestion reads). */
async function placeDaysAgo(token: string, daysAgo: number, cart: { line: (typeof lines)['bar']; quantity: number }[]) {
  const res = await http().post('/app/v1/orders').set(H()).set('Idempotency-Key', randomUUID()).auth(token, { type: 'bearer' }).send({ lines: cart.map((c) => ({ ...c.line, quantity: c.quantity })), notes: null }).expect(201);
  await sf.db.updateTable('orders').set({ created_at: new Date(Date.now() - daysAgo * DAY) }).where('id', '=', res.body.id).execute();
  return res.body.id as string;
}

const item = (sourceId: string, name: string) => ({
  sourceId: `p-${sourceId}`,
  categorySourceId: null,
  name,
  description: null,
  imageUrl: null,
  active: true,
  units: [{ sourceUnitId: 'u-carton', name: 'carton', factor: 24, isDefault: true }],
  variants: [{ sourceId: `v-${sourceId}`, name, sku: null, barcode: null, attributes: {}, active: true }],
  updatedAt: new Date(),
});

beforeAll(async () => {
  process.env.STOREFRONT_AUTH_THROTTLE_LIMIT = '1000';
  sf = await provisionTestStorefront(prisma);
  await createStaffUser(sf.db, { email: 'staff@x.test', name: 'Staff', password: 'staff-password-1' });
  const created = await createAppWithFakeConnectors();
  app = created.app;
  fake = created.fakeFor(sf.schemaName);
  fake.branches = [{ sourceId: 'b-main', name: 'Main', active: true }];
  fake.items = [item('bar', 'Bar'), item('tea', 'Tea')];
  fake.prices.set('__default__', [
    { variantSourceId: 'v-bar', sourceUnitId: 'u-carton', price: egp(22050) },
    { variantSourceId: 'v-tea', sourceUnitId: 'u-carton', price: egp(10000) },
  ]);
  addSourceCustomer(fake, 'c-alice');
  addSourceCustomer(fake, 'c-bob');
  staff = (await http().post('/panel/v1/auth/login').set(H()).send({ email: 'staff@x.test', password: 'staff-password-1' }).expect(200)).body.accessToken;
  await http().post('/panel/v1/catalog/sync').set(H()).auth(staff, { type: 'bearer' }).expect(200);
  alice = await customerToken('01000000001', 'c-alice');
  bob = await customerToken('01000000002', 'c-bob');
  const items = (await http().get('/app/v1/catalog').set(H()).auth(alice, { type: 'bearer' }).expect(200)).body.items as { id: string; name: string; variantId: string; units: { id: string }[] }[];
  const pick = (name: string) => {
    const i = items.find((x) => x.name === name)!;
    return { itemId: i.id, variantId: i.variantId, unitId: i.units[0].id };
  };
  lines = { bar: pick('Bar'), tea: pick('Tea') };
});

afterAll(async () => {
  await app.close();
  await sf.drop();
  await prisma.$disconnect();
  delete process.env.STOREFRONT_AUTH_THROTTLE_LIMIT;
});

describe('favourites', () => {
  const fav = (token: string) => http().get('/app/v1/favourites').set(H()).auth(token, { type: 'bearer' });

  it('adds (twice is fine), lists newest first, removes; each customer has their own', async () => {
    await http().put(`/app/v1/favourites/${lines.bar.variantId}`).set(H()).auth(alice, { type: 'bearer' }).expect(204);
    await new Promise((r) => setTimeout(r, 5));
    await http().put(`/app/v1/favourites/${lines.tea.variantId}`).set(H()).auth(alice, { type: 'bearer' }).expect(204);
    await http().put(`/app/v1/favourites/${lines.tea.variantId}`).set(H()).auth(alice, { type: 'bearer' }).expect(204);
    expect((await fav(alice).expect(200)).body).toEqual({ variantIds: [lines.tea.variantId, lines.bar.variantId] });
    expect((await fav(bob).expect(200)).body).toEqual({ variantIds: [] });

    await http().delete(`/app/v1/favourites/${lines.tea.variantId}`).set(H()).auth(bob, { type: 'bearer' }).expect(204);
    expect((await fav(alice).expect(200)).body.variantIds).toHaveLength(2);
    await http().delete(`/app/v1/favourites/${lines.tea.variantId}`).set(H()).auth(alice, { type: 'bearer' }).expect(204);
    expect((await fav(alice).expect(200)).body).toEqual({ variantIds: [lines.bar.variantId] });
  });

  it('refuses an unknown item and needs a customer token', async () => {
    await http().put(`/app/v1/favourites/${randomUUID()}`).set(H()).auth(alice, { type: 'bearer' }).expect(404);
    await http().put(`/app/v1/favourites/not-a-uuid`).set(H()).auth(alice, { type: 'bearer' }).expect(400);
    await http().get('/app/v1/favourites').set(H()).expect(401);
  });
});

describe('suggested basket', () => {
  const suggested = (token: string) => http().get('/app/v1/orders/suggested').set(H()).auth(token, { type: 'bearer' });

  it('is empty without history', async () => {
    expect((await suggested(bob).expect(200)).body).toEqual({ basedOnOrders: 0, lines: [] });
  });

  it('rebuilds the usual order from past orders, priced now, with the rhythm and what is due', async () => {
    await placeDaysAgo(alice, 30, [{ line: lines.bar, quantity: 4 }, { line: lines.tea, quantity: 1 }]);
    await placeDaysAgo(alice, 20, [{ line: lines.bar, quantity: 6 }]);
    await placeDaysAgo(alice, 9, [{ line: lines.bar, quantity: 5 }]);
    const cancelled = await placeDaysAgo(alice, 1, [{ line: lines.tea, quantity: 9 }]);
    await sf.db.updateTable('orders').set({ status: 'cancelled' }).where('id', '=', cancelled).execute();

    const body = (await suggested(alice).expect(200)).body;
    expect(body.basedOnOrders).toBe(3); // the cancelled one is left out
    expect(body.lines).toHaveLength(1); // tea was bought once only
    expect(body.lines[0]).toMatchObject({
      variantId: lines.bar.variantId,
      unitId: lines.bar.unitId,
      name: 'Bar',
      quantity: 5,
      timesOrdered: 3,
      everyDays: 11,
      due: true, // 9 days since, every ~11 (80% = 8.8)
      unitPrice: { amountMinorUnits: '22050', currency: 'EGP' },
      lineTotal: { amountMinorUnits: '110250', currency: 'EGP' },
    });
    expect((await suggested(bob).expect(200)).body.basedOnOrders).toBe(0);
  });

  it('drops a line the customer can no longer buy', async () => {
    fake.prices.set('__default__', [{ variantSourceId: 'v-tea', sourceUnitId: 'u-carton', price: egp(10000) }]);
    await http().post('/panel/v1/catalog/sync').set(H()).auth(staff, { type: 'bearer' }).expect(200);
    expect((await suggested(alice).expect(200)).body.lines).toEqual([]);
  });
});
