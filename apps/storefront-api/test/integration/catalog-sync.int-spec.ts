import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaClient } from '../../src/database/public/prisma-client';
import type { FakeConnector } from '../../src/modules/connectors/fake/fake-connector';
import { createStaffUser } from '../../src/modules/customers/infrastructure/create-staff.command';
import { addSourceCustomer, createAppWithFakeConnectors, egp } from '../support/fake-storefront-app';
import { provisionTestStorefront, type TestStorefront } from '../support/storefront-tenant';

/**
 * End-to-end: sync from a FakeConnector into the cache, the customer's catalogue with their own prices, panel
 * overrides, and the cart quote (plan §2.2, §5, steps 5).
 */
const prisma = new PrismaClient();
let app: INestApplication;
let sf: TestStorefront;
let fake: FakeConnector;
let staffToken: string;
let gold: string; // token of a customer on price list pl-gold
let plain: string; // token of a customer on the default prices
const http = () => request(app.getHttpServer());
const H = () => ({ 'x-storefront-tenant': sf.slug });
const updated = new Date('2026-12-01T00:00:00Z');

function seedSource() {
  fake.branches = [
    { sourceId: 'b-main', name: 'Main', active: true },
    { sourceId: 'b-old', name: 'Old', active: true },
  ];
  fake.categories = [
    { sourceId: 'cat-sweets', parentSourceId: null, name: 'Sweets', active: true },
    { sourceId: 'cat-choc', parentSourceId: 'cat-sweets', name: 'Chocolate', active: true },
  ];
  const units = [
    { sourceUnitId: null, name: 'piece', factor: 1, isDefault: false },
    { sourceUnitId: 'u-carton', name: 'carton', factor: 24, isDefault: true },
  ];
  fake.items = [
    { sourceId: 'p-bar', categorySourceId: 'cat-choc', name: 'Bar', description: 'milk', imageUrl: null, active: true, units, variants: [{ sourceId: 'v-bar', name: 'Bar', sku: 'BAR', barcode: null, attributes: {}, active: true }], updatedAt: updated },
    {
      sourceId: 'p-juice',
      categorySourceId: null,
      name: 'Juice',
      description: null,
      imageUrl: 'http://img/juice.png',
      active: true,
      units: [units[0]],
      variants: [
        { sourceId: 'v-juice-mango', name: 'Mango', sku: null, barcode: null, attributes: { flavour: 'mango' }, active: true },
        { sourceId: 'v-juice-guava', name: 'Guava', sku: null, barcode: null, attributes: { flavour: 'guava' }, active: true },
      ],
      updatedAt: updated,
    },
    { sourceId: 'p-unpriced', categorySourceId: null, name: 'Unpriced', description: null, imageUrl: null, active: true, units: [units[0]], variants: [{ sourceId: 'v-unpriced', name: 'Unpriced', sku: null, barcode: null, attributes: {}, active: true }], updatedAt: updated },
  ];
  fake.prices.set('__default__', [
    { variantSourceId: 'v-bar', sourceUnitId: null, price: egp(1000) },
    { variantSourceId: 'v-bar', sourceUnitId: 'u-carton', price: egp(22000) },
    { variantSourceId: 'v-juice-mango', sourceUnitId: null, price: egp(750) },
    { variantSourceId: 'v-juice-guava', sourceUnitId: null, price: egp(800) },
  ]);
  fake.prices.set('pl-gold', [{ variantSourceId: 'v-bar', sourceUnitId: 'u-carton', price: egp(20000) }]);
  addSourceCustomer(fake, 'c-gold', 'pl-gold');
  addSourceCustomer(fake, 'c-plain', null);
}

async function syncNow() {
  const res = await http().post('/panel/v1/catalog/sync').set(H()).auth(staffToken, { type: 'bearer' }).expect(200);
  return res.body as { kind: string; error: string | null; counts: Record<string, number> | null }[];
}

async function customerToken(phone: string, sourceCustomerId: string) {
  const branches = await http().get('/panel/v1/branches').set(H()).auth(staffToken, { type: 'bearer' }).expect(200);
  const branchId = branches.body.find((b: { name: string }) => b.name === 'Main').id;
  const inv = await http().post('/panel/v1/customers/invites').set(H()).auth(staffToken, { type: 'bearer' }).send({ phone, name: 'Owner', shopName: null, sourceCustomerId, defaultBranchId: branchId }).expect(201);
  const res = await http().post('/app/v1/auth/accept-invite').set(H()).send({ phone, inviteCode: inv.body.inviteCode, password: 'customer-pass', deviceId: 'device-0001' }).expect(200);
  return res.body.accessToken as string;
}

async function catalog(token: string) {
  return (await http().get('/app/v1/catalog').set(H()).auth(token, { type: 'bearer' }).expect(200)).body as {
    items: { id: string; variantId: string; name: string; featured: boolean; units: { id: string; name: string; price: { amountMinorUnits: string } | null }[] }[];
    categories: { id: string; parentId: string | null; name: string }[];
    syncedAt: string | null;
  };
}

beforeAll(async () => {
  process.env.STOREFRONT_AUTH_THROTTLE_LIMIT = '1000';
  sf = await provisionTestStorefront(prisma);
  await createStaffUser(sf.db, { email: 'staff@x.test', name: 'Staff', password: 'staff-password-1' });
  const created = await createAppWithFakeConnectors();
  app = created.app;
  fake = created.fakeFor(sf.schemaName);
  seedSource();
  staffToken = (await http().post('/panel/v1/auth/login').set(H()).send({ email: 'staff@x.test', password: 'staff-password-1' }).expect(200)).body.accessToken;
  const runs = await syncNow();
  expect(runs.map((r) => [r.kind, r.error])).toEqual([
    ['branches', null],
    ['catalog', null],
    ['prices', null],
  ]);
  gold = await customerToken('01000000001', 'c-gold');
  plain = await customerToken('01000000002', 'c-plain');
  // No re-sync here: linking a customer loads their price list on the spot.
});

afterAll(async () => {
  await app.close();
  await sf.drop();
  await prisma.$disconnect();
  delete process.env.STOREFRONT_AUTH_THROTTLE_LIMIT;
});

describe('catalogue', () => {
  it("shows each customer their own price list, falling back to the default prices", async () => {
    const g = await catalog(gold);
    const p = await catalog(plain);
    const cartonPrice = (c: Awaited<ReturnType<typeof catalog>>) => c.items.find((i) => i.name === 'Bar')!.units.find((u) => u.name === 'carton')!.price!.amountMinorUnits;
    expect(cartonPrice(g)).toBe('20000');
    expect(cartonPrice(p)).toBe('22000');
    // Piece has no gold price: the default applies.
    expect(g.items.find((i) => i.name === 'Bar')!.units.find((u) => u.name === 'piece')!.price!.amountMinorUnits).toBe('1000');
  });

  it('lists one entry per variant, leaves out what nobody can buy, and keeps the category tree', async () => {
    const c = await catalog(plain);
    expect(c.items.map((i) => i.name).sort()).toEqual(['Bar', 'Juice - Guava', 'Juice - Mango']);
    const sweets = c.categories.find((x) => x.name === 'Sweets')!;
    expect(c.categories.find((x) => x.name === 'Chocolate')!.parentId).toBe(sweets.id);
    expect(c.syncedAt).not.toBeNull();
  });

  it('applies panel overrides: hidden items vanish, featured ones come first', async () => {
    const c = await catalog(plain);
    const mango = c.items.find((i) => i.name === 'Juice - Mango')!;
    const bar = c.items.find((i) => i.name === 'Bar')!;
    await http().put(`/panel/v1/catalog/items/${mango.id}/override`).set(H()).auth(staffToken, { type: 'bearer' }).send({ hidden: true }).expect(200);
    await http().put(`/panel/v1/catalog/items/${bar.id}/override`).set(H()).auth(staffToken, { type: 'bearer' }).send({ featured: true, description: 'Best seller' }).expect(200);
    const after = await catalog(plain);
    expect(after.items.map((i) => i.name)).toEqual(['Bar']);
    expect(after.items[0].featured).toBe(true);

    // The override survives a sync.
    await syncNow();
    expect((await catalog(plain)).items.map((i) => i.name)).toEqual(['Bar']);
    // The panel still lists every item, with its override.
    const panel = (await http().get('/panel/v1/catalog/items').set(H()).auth(staffToken, { type: 'bearer' }).expect(200)).body as { name: string; hidden: boolean; featured: boolean; description: string | null }[];
    expect(panel.map((i) => i.name)).toEqual(['Bar', 'Juice', 'Unpriced']);
    expect(panel.find((i) => i.name === 'Juice')).toMatchObject({ hidden: true, featured: false });
    expect(panel.find((i) => i.name === 'Bar')).toMatchObject({ hidden: false, featured: true, description: 'Best seller' });
    const searched = (await http().get('/panel/v1/catalog/items?q=jui').set(H()).auth(staffToken, { type: 'bearer' }).expect(200)).body as { name: string }[];
    expect(searched.map((i) => i.name)).toEqual(['Juice']);
    await http().put(`/panel/v1/catalog/items/${mango.id}/override`).set(H()).auth(staffToken, { type: 'bearer' }).send({ hidden: false }).expect(200);
  });
});

describe('quote', () => {
  it('re-prices the cart for this customer and reports what cannot be bought', async () => {
    const c = await catalog(gold);
    const bar = c.items.find((i) => i.name === 'Bar')!;
    const carton = bar.units.find((u) => u.name === 'carton')!;
    const unpriced = (await sf.db.selectFrom('catalog_variants as v').innerJoin('catalog_units as u', 'u.item_id', 'v.item_id').select(['v.item_id', 'v.id as variant_id', 'u.id as unit_id']).where('v.source_id', '=', 'v-unpriced').executeTakeFirstOrThrow());
    const body = {
      lines: [
        { itemId: bar.id, variantId: bar.variantId, unitId: carton.id, quantity: 3 },
        { itemId: unpriced.item_id, variantId: unpriced.variant_id, unitId: unpriced.unit_id, quantity: 1 },
        { itemId: bar.id, variantId: bar.variantId, unitId: '00000000-0000-4000-8000-000000000000', quantity: 1 },
      ],
    };
    const g = await http().post('/app/v1/orders/quote').set(H()).auth(gold, { type: 'bearer' }).send(body).expect(200);
    expect(g.body.total).toEqual({ amountMinorUnits: '60000', currency: 'EGP' });
    expect(g.body.unavailable.map((u: { reason: string }) => u.reason)).toEqual(['no_price', 'not_found']);
    const p = await http().post('/app/v1/orders/quote').set(H()).auth(plain, { type: 'bearer' }).send(body).expect(200);
    expect(p.body.total).toEqual({ amountMinorUnits: '66000', currency: 'EGP' });
  });
});

describe('re-sync', () => {
  it('follows the source: dropped prices, units, variants and branches are removed or switched off; price list changes are picked up', async () => {
    fake.prices.set('__default__', fake.prices.get('__default__')!.filter((p) => p.variantSourceId !== 'v-juice-guava'));
    fake.items[0] = { ...fake.items[0], units: [fake.items[0].units[1]], updatedAt: new Date() };
    fake.branches = fake.branches.filter((b) => b.sourceId !== 'b-old');
    fake.customers.get('c-plain')!.priceListRef = 'pl-gold';
    await syncNow();

    const p = await catalog(plain);
    expect(p.items.map((i) => i.name).sort()).toEqual(['Bar', 'Juice - Mango']);
    expect(p.items.find((i) => i.name === 'Bar')!.units.map((u) => [u.name, u.price?.amountMinorUnits])).toEqual([['carton', '20000']]);
    const old = await sf.db.selectFrom('branches').select('active').where('source_id', '=', 'b-old').executeTakeFirstOrThrow();
    expect(old.active).toBe(false);
  });

  it('asks only for changes since the last good run', async () => {
    const before = fake.calls.length;
    const spy = jest.spyOn(fake, 'syncCatalog');
    await syncNow();
    expect(spy).toHaveBeenCalledWith(expect.any(Date));
    expect(fake.calls.length).toBeGreaterThan(before);
    spy.mockRestore();
  });

  it('records a failed step and still runs the others', async () => {
    fake.failNext(1); // listBranches
    const runs = await syncNow();
    expect(runs[0].error).toBe('fake failure');
    expect(runs[1].error).toBeNull();
    expect(runs[2].error).toBeNull();
    const list = await http().get('/panel/v1/catalog/sync-runs').set(H()).auth(staffToken, { type: 'bearer' }).expect(200);
    expect(list.body[0]).toHaveProperty('kind');
  });

  it('a customer token cannot trigger a sync', async () => {
    await http().post('/panel/v1/catalog/sync').set(H()).auth(gold, { type: 'bearer' }).expect(401);
  });
});

describe('source customers picker', () => {
  it('searches the source and marks who is already linked', async () => {
    const res = await http().get('/panel/v1/source-customers?q=customer').set(H()).auth(staffToken, { type: 'bearer' }).expect(200);
    expect(res.body.find((c: { sourceCustomerId: string }) => c.sourceCustomerId === 'c-gold').linked).toBe(true);
  });

  it('answers 502 when the source fails', async () => {
    fake.failNext(1);
    const res = await http().get('/panel/v1/source-customers?q=customer').set(H()).auth(staffToken, { type: 'bearer' }).expect(502);
    expect(res.body.code).toBe('source_unavailable');
  });
});
