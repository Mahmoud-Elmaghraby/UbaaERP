import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { PrismaClient } from '../../src/database/public/prisma-client';
import type { SourceItem } from '../../src/modules/connectors/connector';
import type { FakeConnector } from '../../src/modules/connectors/fake/fake-connector';
import { createStaffUser } from '../../src/modules/customers/infrastructure/create-staff.command';
import { addSourceCustomer, createAppWithFakeConnectors, egp } from '../support/fake-storefront-app';
import { provisionTestStorefront, type TestStorefront } from '../support/storefront-tenant';

/**
 * The paged catalogue the app scrolls through: only what this customer can buy, by category (with sub-categories),
 * favourites, and a search that forgives Arabic spelling, plus barcode and SKU.
 */
const prisma = new PrismaClient();
let app: INestApplication;
let sf: TestStorefront;
let fake: FakeConnector;
let staff: string;
let alice: string; // on the "vip" price list
let bob: string; // default prices only
const http = () => request(app.getHttpServer());
const H = () => ({ 'x-storefront-tenant': sf.slug });

type PageItem = { id: string; variantId: string; name: string; categoryId: string | null; featured: boolean };
type Page = { items: PageItem[]; nextCursor: string | null };

const item = (id: string, name: string, categorySourceId: string | null, variants: { name: string; sku?: string; barcode?: string }[] = [{ name }]): SourceItem => ({
  sourceId: `p-${id}`,
  categorySourceId,
  name,
  description: null,
  imageUrl: null,
  active: true,
  units: [{ sourceUnitId: 'u-carton', name: 'كرتونة', factor: 24, isDefault: true }],
  variants: variants.map((v, n) => ({ sourceId: `v-${id}-${n}`, name: v.name, sku: v.sku ?? null, barcode: v.barcode ?? null, attributes: {}, active: true })),
  updatedAt: new Date(),
});

async function customerToken(phone: string, sourceCustomerId: string) {
  const branchId = (await http().get('/panel/v1/branches').set(H()).auth(staff, { type: 'bearer' }).expect(200)).body[0].id;
  const inv = await http().post('/panel/v1/customers/invites').set(H()).auth(staff, { type: 'bearer' }).send({ phone, name: 'Owner', shopName: null, sourceCustomerId, defaultBranchId: branchId }).expect(201);
  return (await http().post('/app/v1/auth/accept-invite').set(H()).send({ phone, inviteCode: inv.body.inviteCode, password: 'customer-pass', deviceId: 'device-0001' }).expect(200)).body.accessToken as string;
}

const page = async (token: string, query: Record<string, string | number> = {}): Promise<Page> =>
  (await http().get('/app/v1/catalog/items').query(query).set(H()).auth(token, { type: 'bearer' }).expect(200)).body;

/** Every page, following the cursors. */
async function all(token: string, query: Record<string, string | number> = {}): Promise<PageItem[]> {
  const items: PageItem[] = [];
  let cursor: string | null = null;
  do {
    const p: Page = await page(token, { ...query, ...(cursor ? { cursor } : {}) });
    items.push(...p.items);
    cursor = p.nextCursor;
  } while (cursor);
  return items;
}
const names = (items: PageItem[]) => items.map((i) => i.name).sort();

beforeAll(async () => {
  process.env.STOREFRONT_AUTH_THROTTLE_LIMIT = '1000';
  sf = await provisionTestStorefront(prisma);
  await createStaffUser(sf.db, { email: 'staff@x.test', name: 'Staff', password: 'staff-password-1' });
  const created = await createAppWithFakeConnectors();
  app = created.app;
  fake = created.fakeFor(sf.schemaName);
  fake.branches = [{ sourceId: 'b-main', name: 'Main', active: true }];
  fake.categories = [
    { sourceId: 'c-food', parentSourceId: null, name: 'أغذية', active: true },
    { sourceId: 'c-snacks', parentSourceId: 'c-food', name: 'سناكس', active: true },
    { sourceId: 'c-drinks', parentSourceId: null, name: 'مشروبات', active: true },
  ];
  fake.items = [
    item('tea', 'شاي العروسة', 'c-drinks', [{ name: 'شاي العروسة', sku: 'TEA-01', barcode: '6221000111' }]),
    item('water', 'مية معدنية', 'c-drinks'),
    item('coffee', 'قهوة', 'c-drinks', [{ name: 'بن' }, { name: 'نسكافيه' }]),
    item('biscuit', 'بسكويت', 'c-snacks'),
    item('chips', 'شيبسي', 'c-snacks'), // no price anywhere: nobody sees it
    item('rice', 'أرز', 'c-food'),
    item('cheese', 'جبنة', 'c-food'), // only on the vip list
    item('bags', 'أكياس قمامة', null),
    ...Array.from({ length: 6 }, (_, n) => item(`x${n}`, `صنف ${n}`, null)),
  ];
  const priced = fake.items
    .filter((i) => !['p-chips', 'p-cheese'].includes(i.sourceId))
    .flatMap((i) => i.variants.map((v) => ({ variantSourceId: v.sourceId, sourceUnitId: 'u-carton', price: egp(10000) })));
  fake.prices.set('__default__', priced);
  fake.prices.set('vip', [{ variantSourceId: 'v-cheese-0', sourceUnitId: 'u-carton', price: egp(5000) }]);
  addSourceCustomer(fake, 'c-alice', 'vip');
  addSourceCustomer(fake, 'c-bob');
  staff = (await http().post('/panel/v1/auth/login').set(H()).send({ email: 'staff@x.test', password: 'staff-password-1' }).expect(200)).body.accessToken;
  await http().post('/panel/v1/catalog/sync').set(H()).auth(staff, { type: 'bearer' }).expect(200);
  alice = await customerToken('01000000001', 'c-alice');
  bob = await customerToken('01000000002', 'c-bob');
  // Price lists are synced for the customers the shop has: again now that alice (vip) has joined.
  await http().post('/panel/v1/catalog/sync').set(H()).auth(staff, { type: 'bearer' }).expect(200);
});

afterAll(async () => {
  await app.close();
  await sf.drop();
  await prisma.$disconnect();
  delete process.env.STOREFRONT_AUTH_THROTTLE_LIMIT;
});

describe('paged catalogue', () => {
  it('walks the whole catalogue a page at a time: same items as the full catalogue, none twice', async () => {
    const first = await page(alice, { limit: 4 });
    expect(first.items).toHaveLength(4);
    expect(first.nextCursor).toBe('4');

    const items = await all(alice, { limit: 4 });
    const full = (await http().get('/app/v1/catalog').set(H()).auth(alice, { type: 'bearer' }).expect(200)).body.items as PageItem[];
    expect(names(items)).toEqual(names(full));
    expect(new Set(items.map((i) => i.variantId)).size).toBe(items.length);
    expect(items).toHaveLength(14); // 13 entries priced by default (coffee has 2 variants) + vip cheese
  });

  it('shows each customer only what they can buy at a price', async () => {
    const forAlice = names(await all(alice, { limit: 60 }));
    const forBob = names(await all(bob, { limit: 60 }));
    expect(forAlice).toContain('جبنة');
    expect(forBob).not.toContain('جبنة');
    expect([...forAlice, ...forBob]).not.toContain('شيبسي');
    expect(forAlice).toEqual(expect.arrayContaining(['قهوة - بن', 'قهوة - نسكافيه']));
  });

  it('filters by category, sub-categories included', async () => {
    const { categories } = (await http().get('/app/v1/catalog/categories').set(H()).auth(alice, { type: 'bearer' }).expect(200)).body as { categories: { id: string; name: string; parentId: string | null }[] };
    const id = (name: string) => categories.find((c) => c.name === name)!.id;
    expect(names(await all(alice, { categoryId: id('أغذية') }))).toEqual(['أرز', 'بسكويت', 'جبنة']);
    expect(names(await all(bob, { categoryId: id('سناكس') }))).toEqual(['بسكويت']);
    expect(names(await all(bob, { categoryId: id('مشروبات') }))).toEqual(['شاي العروسة', 'قهوة - بن', 'قهوة - نسكافيه', 'مية معدنية']);
    expect(await page(bob, { categoryId: randomUUID() })).toEqual({ items: [], nextCursor: null });
  });

  it('lists only the customer own favourites', async () => {
    const water = (await all(alice)).find((i) => i.name === 'مية معدنية')!;
    await http().put(`/app/v1/favourites/${water.variantId}`).set(H()).auth(alice, { type: 'bearer' }).expect(204);
    expect(names(await all(alice, { favourites: 'true' }))).toEqual(['مية معدنية']);
    expect(await page(bob, { favourites: 'true' })).toEqual({ items: [], nextCursor: null });
    expect((await page(alice, { favourites: 'false' })).items.length).toBeGreaterThan(1);
  });

  it('searches names forgiving Arabic spelling, every word, plus exact barcode and any-case SKU', async () => {
    const search = async (q: string) => names(await all(bob, { q }));
    expect(await search('اكياس')).toEqual(['أكياس قمامة']);
    expect(await search('ميه')).toEqual(['مية معدنية']);
    expect(await search('شاى عروسه')).toEqual(['شاي العروسة']);
    expect(await search('نسكافيه')).toEqual(['قهوة - نسكافيه']);
    expect(await search('قهوه')).toEqual(['قهوة - بن', 'قهوة - نسكافيه']);
    expect(await search('6221000111')).toEqual(['شاي العروسة']);
    expect(await search('tea-01')).toEqual(['شاي العروسة']);
    expect(await search('622100')).toEqual([]); // barcodes match whole only
    expect(await search('%')).toEqual([]);
    expect(await search('شاي مية')).toEqual([]);
  });

  it('follows the shop overrides: hidden items vanish, featured ones lead the first page', async () => {
    const rice = (await all(bob)).find((i) => i.name === 'أرز')!;
    const bags = (await all(bob)).find((i) => i.name === 'أكياس قمامة')!;
    await http().put(`/panel/v1/catalog/items/${rice.id}/override`).set(H()).auth(staff, { type: 'bearer' }).send({ hidden: true }).expect(200);
    await http().put(`/panel/v1/catalog/items/${bags.id}/override`).set(H()).auth(staff, { type: 'bearer' }).send({ featured: true }).expect(200);
    expect(names(await all(bob))).not.toContain('أرز');
    const first = await page(bob, { limit: 3 });
    expect(first.items[0]).toMatchObject({ name: 'أكياس قمامة', featured: true });
  });

  it('validates the query and needs a customer token', async () => {
    await http().get('/app/v1/catalog/items').query({ limit: 0 }).set(H()).auth(bob, { type: 'bearer' }).expect(400);
    await http().get('/app/v1/catalog/items').query({ limit: 61 }).set(H()).auth(bob, { type: 'bearer' }).expect(400);
    await http().get('/app/v1/catalog/items').query({ cursor: 'abc' }).set(H()).auth(bob, { type: 'bearer' }).expect(400);
    await http().get('/app/v1/catalog/items').query({ categoryId: 'food' }).set(H()).auth(bob, { type: 'bearer' }).expect(400);
    await http().get('/app/v1/catalog/items').set(H()).expect(401);
    await http().get('/app/v1/catalog/categories').set(H()).expect(401);
  });

  it('gives the categories with their parents and the last sync time', async () => {
    const body = (await http().get('/app/v1/catalog/categories').set(H()).auth(bob, { type: 'bearer' }).expect(200)).body as { categories: { id: string; name: string; parentId: string | null }[]; syncedAt: string | null };
    expect(body.categories.map((c) => c.name).sort()).toEqual(['أغذية', 'سناكس', 'مشروبات']);
    const food = body.categories.find((c) => c.name === 'أغذية')!;
    expect(body.categories.find((c) => c.name === 'سناكس')!.parentId).toBe(food.id);
    expect(food.parentId).toBeNull();
    expect(body.syncedAt).not.toBeNull();
  });
});
