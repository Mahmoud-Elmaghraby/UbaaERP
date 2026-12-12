import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type { Kysely } from 'kysely';
import request from 'supertest';
import { createTenantKyselyClient, type TenantDatabase } from '../../src/database/tenant/kysely-client';
import { mustGetTestDatabaseUrl } from '../support/test-tenant';
import { createE2eApp } from './app';
import { authHeader, loginAs, type LoggedInSession } from './auth-helpers';
import { E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD } from './global-setup';
import { serializeModuleToggles } from './module-toggle-lock';

/**
 * The read side of /integration/v1 (storefront plan §4.3, step 8) over real HTTP: catalogue delta with paging, the
 * price feed priced by the shared rules (customer list and the tenant's normal prices), branches, customer search
 * and context, statement and open invoices — each behind its own scope.
 */
describe('Integration API reads (e2e)', () => {
  let app: INestApplication;
  let db: Kysely<TenantDatabase>;
  let readKey: string;
  let catalogOnlyKey: string;
  let owner: LoggedInSession;
  const schema = () => process.env.TEST_E2E_TENANT_SCHEMA as string;
  const http = () => request(app.getHttpServer());
  const get = (path: string, key = readKey) => http().get(`/integration/v1/${path}`).set('Authorization', `Bearer ${key}`);
  const suffix = Date.now().toString().slice(-8);
  const ids = { product: randomUUID(), variant: randomUUID(), carton: randomUUID(), piece: randomUUID(), category: randomUUID(), customer: randomUUID(), list: '' };

  beforeAll(async () => {
    app = await createE2eApp();
    db = createTenantKyselyClient(mustGetTestDatabaseUrl(), schema());
    owner = await loginAs(app, schema(), E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD);

    await db.insertInto('units_of_measure').values([
      { id: ids.piece, name: `قطعة ${suffix}`, symbol: `pc${suffix}`, is_active: true, conversion_factor: '1' },
      { id: ids.carton, name: `كرتونة ${suffix}`, symbol: `ct${suffix}`, is_active: true, conversion_factor: '1' },
    ]).execute();
    await db.insertInto('product_categories').values({ id: ids.category, name: `Sweets ${suffix}`, parent_id: null }).execute();
    await db.insertInto('products').values({
      id: ids.product, code: `IR-${suffix}`, name: `Bounty ${suffix}`, unit_of_measure_id: ids.piece, tracking_type: 'none',
      is_active: true, track_variants: false, category_id: ids.category, sale_price_amount: '4700', sale_price_currency: 'EGP',
    }).execute();
    await db.insertInto('product_variants').values({ id: ids.variant, product_id: ids.product, sku: `IRS-${suffix}`, is_active: true }).execute();
    await db.insertInto('product_units').values({
      id: randomUUID(), product_id: ids.product, unit_of_measure_id: ids.carton, factor: '24', is_default_sale: true,
      sale_price_amount: '99264', sale_price_currency: 'EGP',
    }).execute();
    const list = await http().post('/price-lists').set(...authHeader(owner)).send({
      name: `Wholesale ${suffix}`, currency: 'EGP', adjustPercent: '-10',
      items: [
        { productId: ids.product, productVariantId: null, minQuantity: '0', priceAmountMinorUnits: '4136' },
        { productId: ids.product, productVariantId: null, minQuantity: '240', priceAmountMinorUnits: '4000' },
      ],
    }).expect(201);
    ids.list = list.body.id;
    await db.insertInto('customers').values({
      id: ids.customer, name: `Sabah Market ${suffix}`, code: `SM-${suffix}`, customer_type: 'business', contact_person: null, email: null,
      phone: `0100${suffix}`, address: null, tax_number: null, withholding_tax_rule_id: null, default_currency: 'EGP', payment_terms_days: null,
      notes: null, is_active: true, is_system_default: false, custom_fields: '{}', opening_balance_currency: null, opening_balance_date: null,
      price_list_id: ids.list, credit_limit_amount: '500000',
    }).execute();
  });

  afterAll(async () => {
    await db.destroy();
    await app.close();
  });

  serializeModuleToggles(() => db, ['storefront']);

  // Toggles are reset after every test (the lock helper): keys are made once, with the module on, under the lock.
  beforeEach(async () => {
    if (readKey) return;
    await db
      .insertInto('tenant_feature_toggles')
      .values({ feature_key: 'storefront', enabled: true })
      .onConflict((oc) => oc.column('feature_key').doUpdateSet({ enabled: true }))
      .execute();
    owner = await loginAs(app, schema(), E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD);
    readKey = (await http().post('/integrations/keys').set(...authHeader(owner))
      .send({ name: 'Reads', scopes: ['catalog:read', 'customers:read', 'statements:read'] }).expect(201)).body.key;
    catalogOnlyKey = (await http().post('/integrations/keys').set(...authHeader(owner))
      .send({ name: 'Catalog only', scopes: ['catalog:read'] }).expect(201)).body.key;
  });

  it('serves the catalogue with units, variants and categories, paged and as a delta', async () => {
    const since = new Date(Date.now() - 60_000).toISOString();
    const pages: { id: string }[] = [];
    let cursor: string | null = null;
    let first = true;
    do {
      const res = await get(`catalog?limit=1&updatedSince=${encodeURIComponent(since)}${cursor ? `&cursor=${cursor}` : ''}`).expect(200);
      expect(res.body.products.length).toBeLessThanOrEqual(1);
      if (!first) expect(res.body.categories).toEqual([]);
      if (first) expect(res.body.categories.some((c: { id: string }) => c.id === ids.category)).toBe(true);
      first = false;
      pages.push(...res.body.products);
      cursor = res.body.nextCursor;
    } while (cursor);
    const product = pages.find((p) => p.id === ids.product) as unknown as Record<string, unknown>;
    expect(product).toMatchObject({
      name: `Bounty ${suffix}`,
      categoryId: ids.category,
      active: true,
      defaultPrice: { amountMinorUnits: '4700', currency: 'EGP' },
      units: [
        { unitOfMeasureId: null, name: `قطعة ${suffix}`, factor: 1, isDefaultSaleUnit: false },
        { unitOfMeasureId: ids.carton, name: `كرتونة ${suffix}`, factor: 24, isDefaultSaleUnit: true },
      ],
      variants: [{ id: ids.variant, sku: `IRS-${suffix}`, active: true, attributes: {} }],
    });

    // Nothing changed after now → not in the delta.
    const later = await get(`catalog?updatedSince=${encodeURIComponent(new Date(Date.now() + 60_000).toISOString())}`).expect(200);
    expect(later.body.products.some((p: { id: string }) => p.id === ids.product)).toBe(false);
  });

  it('prices every unit with the shared rules: the customer list and the normal prices', async () => {
    const collect = async (listId: string) => {
      const all: { productVariantId: string; unitOfMeasureId: string | null; price: { amountMinorUnits: string } }[] = [];
      let cursor: string | null = null;
      let currency = '';
      do {
        const res = await get(`price-lists/${listId}/prices?limit=50${cursor ? `&cursor=${cursor}` : ''}`).expect(200);
        currency = res.body.currency;
        all.push(...res.body.prices);
        cursor = res.body.nextCursor;
      } while (cursor);
      return { currency, mine: all.filter((p) => p.productVariantId === ids.variant) };
    };
    const listed = await collect(ids.list);
    expect(listed.currency).toBe('EGP');
    // Fixed product price 41.36 per piece; a carton is 24 pieces (breaks above the base quantity are not in the feed).
    expect(listed.mine).toEqual([
      { productVariantId: ids.variant, unitOfMeasureId: null, price: { amountMinorUnits: '4136', currency: 'EGP' } },
      { productVariantId: ids.variant, unitOfMeasureId: ids.carton, price: { amountMinorUnits: '99264', currency: 'EGP' } },
    ]);
    const normal = await collect('default');
    expect(normal.mine.map((p) => [p.unitOfMeasureId, p.price.amountMinorUnits])).toEqual([[null, '4700'], [ids.carton, '99264']]);

    await get('price-lists/not-a-list/prices').expect(400);
    await get(`price-lists/${randomUUID()}/prices`).expect(404);
  });

  it('lists branches and finds customers by name, code or phone', async () => {
    const branches = await get('branches').expect(200);
    expect(branches.body.length).toBeGreaterThan(0);
    expect(branches.body[0]).toEqual({ id: expect.any(String), name: expect.any(String), active: expect.any(Boolean) });

    for (const q of [`Sabah Market ${suffix}`, `SM-${suffix}`, suffix]) {
      const found = await get(`customers?q=${encodeURIComponent(q)}`).expect(200);
      expect(found.body).toContainEqual({ id: ids.customer, name: `Sabah Market ${suffix}`, phone: `0100${suffix}`, branchId: null });
    }
    await get('customers?q=').expect(400);
    await get(`customers?q=${suffix}`, catalogOnlyKey).expect(403);
  });

  it("gives a customer's context, statement and open invoices", async () => {
    const context = await get(`customers/${ids.customer}/context`).expect(200);
    expect(context.body).toEqual({
      customerId: ids.customer,
      name: `Sabah Market ${suffix}`,
      priceListId: ids.list,
      creditLimit: { amountMinorUnits: '500000', currency: 'EGP' },
      balance: { amountMinorUnits: '0', currency: 'EGP' },
      minimumOrder: null,
      credit: {
        mode: 'warn',
        committed: { amountMinorUnits: '0', currency: 'EGP' },
        overdueMode: 'warn',
        overdueCount: 0,
        overdueAmount: { amountMinorUnits: '0', currency: 'EGP' },
      },
      active: true,
    });
    // Minimum order (migration 0172): the shop default in the company currency, then the customer's own wins.
    await db.insertInto('app_settings').values({ key: 'sales.storefrontMinimumOrder', value: JSON.stringify(750.5), updated_by: null }).execute();
    try {
      const withDefault = await get(`customers/${ids.customer}/context`).expect(200);
      expect(withDefault.body.minimumOrder).toEqual({ amountMinorUnits: '75050', currency: 'EGP' });
      await db.updateTable('customers').set({ minimum_order_amount: '20000' }).where('id', '=', ids.customer).execute();
      const own = await get(`customers/${ids.customer}/context`).expect(200);
      expect(own.body.minimumOrder).toEqual({ amountMinorUnits: '20000', currency: 'EGP' });
    } finally {
      await db.updateTable('customers').set({ minimum_order_amount: null }).where('id', '=', ids.customer).execute();
      await db.deleteFrom('app_settings').where('key', '=', 'sales.storefrontMinimumOrder').execute();
    }
    const statement = await get(`customers/${ids.customer}/statement?from=2026-01-01`).expect(200);
    expect(statement.body).toMatchObject({ partyKind: 'customer', party: { id: ids.customer }, currency: 'EGP', rows: [] });
    await get(`customers/${ids.customer}/open-invoices`).expect(200, []);

    await get(`customers/${randomUUID()}/context`).expect(404);
    await get(`customers/${randomUUID()}/open-invoices`).expect(404);
    await get(`customers/${ids.customer}/statement`, catalogOnlyKey).expect(403);
    await get(`customers/${ids.customer}/context`, catalogOnlyKey).expect(403);
  });
});
