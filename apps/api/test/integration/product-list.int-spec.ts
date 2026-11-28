import { randomUUID } from 'node:crypto';
import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../src/database/tenant/kysely-client';
import { KyselyProductRepository } from '../../src/modules/inventory/infrastructure/persistence/kysely-product.repository';
import type { ListScope } from '../../src/shared/list-scope/list-scope';
import { openIntegrationDb, uniqueSuffix } from './tenant-db';

/**
 * Gap #59 phase 3: the products list pages in SQL — by name, active / inactive counts, a category filter that takes
 * in its sub-categories (and narrows the counts too), and search by code, name, a variant's SKU / barcode or an
 * extra pack barcode.
 */
describe('Products list, server-paged (integration, real Postgres)', () => {
  let db: Kysely<TenantDatabase>;
  const repo = new KyselyProductRepository();
  const all: ListScope = { branchIds: null, mainBranchId: null };
  const wide = { limit: 50, offset: 0 };
  let s: string;
  const p: Record<string, string> = {};
  let parent: string;
  let child: string;

  beforeAll(async () => {
    db = openIntegrationDb();
    s = uniqueSuffix();
    const unitId = randomUUID();
    await db.insertInto('units_of_measure').values({ id: unitId, name: `u-${s}`, symbol: `u${s}`, is_active: true, conversion_factor: '1' }).execute();
    parent = randomUUID();
    child = randomUUID();
    await db.insertInto('product_categories').values({ id: parent, name: `شوكولاتة ${s}`, parent_id: null }).execute();
    await db.insertInto('product_categories').values({ id: child, name: `بار ${s}`, parent_id: parent }).execute();
    const product = async (key: string, name: string, categoryId: string | null, active: boolean, barcode: string | null) => {
      const id = randomUUID();
      await db
        .insertInto('products')
        .values({ id, code: `LP-${key}-${s}`, name: `${name} ${s}`, unit_of_measure_id: unitId, tracking_type: 'none', item_type: 'stock', is_active: active, track_variants: false, category_id: categoryId })
        .execute();
      const variant = randomUUID();
      await db.insertInto('product_variants').values({ id: variant, product_id: id, sku: `SKU-${key}-${s}`, barcode, is_active: true }).execute();
      p[key] = id;
      return variant;
    };
    await product('a', 'أ كيت كات', parent, true, `622${s}1`);
    const b = await product('b', 'ب سنيكرز', child, true, null);
    await product('c', 'ج قديم', null, false, null);
    await db.insertInto('product_barcodes').values({ id: randomUUID(), product_variant_id: b, barcode: `PACK-${s}`, quantity: '12', label: null }).execute();
  });

  afterAll(async () => {
    await db.destroy();
  });

  it('pages by name with active / inactive counts', async () => {
    const result = await repo.listPage(db, { q: s }, all, { limit: 2, offset: 0 });
    expect(result.rows.map((r) => r.id)).toEqual([p.a, p.b]);
    expect(result.total).toBe(3);
    expect(result.statusCounts).toEqual({ all: 3, active: 2, inactive: 1 });
    expect((await repo.listPage(db, { q: s, status: 'inactive' }, all, wide)).rows.map((r) => r.id)).toEqual([p.c]);
  });

  it('a category takes in its sub-categories and narrows the counts', async () => {
    const parentPage = await repo.listPage(db, { q: s, categoryId: parent }, all, wide);
    expect(parentPage.rows.map((r) => r.id)).toEqual([p.a, p.b]);
    expect(parentPage.statusCounts).toEqual({ all: 2, active: 2 });
    expect((await repo.listPage(db, { categoryId: child }, all, wide)).rows.map((r) => r.id)).toEqual([p.b]);
  });

  it('search folds Arabic spelling variants and Arabic-Indic digits, like the old in-browser search', async () => {
    expect((await repo.listPage(db, { q: `ا كيت كات ${s}` }, all, wide)).rows.map((r) => r.id)).toEqual([p.a]); // أ → ا
    expect((await repo.listPage(db, { q: `lp-A-${s}` }, all, wide)).rows.map((r) => r.id)).toEqual([p.a]); // case
    expect((await repo.listPage(db, { q: `٦٢٢${s}1` }, all, wide)).rows.map((r) => r.id)).toEqual([p.a]); // ٦٢٢ → 622
  });

  it('search finds the SKU, the variant barcode and an extra pack barcode', async () => {
    expect((await repo.listPage(db, { q: `SKU-b-${s}` }, all, wide)).rows.map((r) => r.id)).toEqual([p.b]);
    expect((await repo.listPage(db, { q: `622${s}1` }, all, wide)).rows.map((r) => r.id)).toEqual([p.a]);
    expect((await repo.listPage(db, { q: `PACK-${s}` }, all, wide)).rows.map((r) => r.id)).toEqual([p.b]);
  });
});
