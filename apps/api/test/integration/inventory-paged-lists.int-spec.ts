import { randomUUID } from 'node:crypto';
import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../src/database/tenant/kysely-client';
import { KyselyStockMovementRepository } from '../../src/modules/inventory/infrastructure/persistence/kysely-stock-movement.repository';
import { KyselyStockAdjustmentRepository } from '../../src/modules/inventory/infrastructure/persistence/kysely-stock-adjustment.repository';
import { KyselyStockCountRepository } from '../../src/modules/inventory/infrastructure/persistence/kysely-stock-count.repository';
import { KyselyLandedCostRepository } from '../../src/modules/inventory/infrastructure/persistence/kysely-landed-cost.repository';
import { KyselyAuditLogRepository } from '../../src/modules/users-permissions/infrastructure/persistence/kysely-audit-log.repository';
import { AuditLogsService } from '../../src/modules/users-permissions/application/services/audit-logs.service';
import type { ListScope } from '../../src/shared/list-scope/list-scope';
import { mainBranchId, openIntegrationDb, uniqueSuffix } from './tenant-db';

/**
 * Gap #59 wave 2 (the two-month Alomda simulation: 168k stock movements, 113k audit entries): the movements ledger,
 * stock adjustments, stock counts, landed costs and the audit log page in SQL, with totals / counts for the whole
 * result and the user's branches (the warehouse's branch) applied in SQL. Every query is narrowed to this test's rows.
 */
describe('Inventory server-paged lists (integration, real Postgres)', () => {
  let db: Kysely<TenantDatabase>;
  let main: string;
  let otherBranch: string;
  let s: string;
  const all: ListScope = { branchIds: null, mainBranchId: null };
  let otherOnly: ListScope;
  const movements = new KyselyStockMovementRepository();
  const adjustments = new KyselyStockAdjustmentRepository();
  const counts = new KyselyStockCountRepository();
  const landedCosts = new KyselyLandedCostRepository();
  const auditLogs = new KyselyAuditLogRepository();

  let variantId: string;
  let mainStore: { id: string; location: string };
  let otherStore: { id: string; location: string };
  /** Past the plain endpoint's old 200-row default (and its 5,000 ceiling only by paging). */
  const MAIN_MOVEMENTS = 260;
  const OTHER_MOVEMENTS = 5;

  beforeAll(async () => {
    db = openIntegrationDb();
    s = uniqueSuffix();
    main = await mainBranchId(db);
    otherBranch = randomUUID();
    await db.insertInto('branches').values({ id: otherBranch, name: `IB ${s}`, code: `IB-${s}`, address: null, is_active: true, custom_fields: '{}' }).execute();
    otherOnly = { branchIds: [otherBranch], mainBranchId: main };

    const warehouse = async (branchId: string) => {
      const id = randomUUID();
      await db.insertInto('warehouses').values({ id, name: `IW ${s} ${uniqueSuffix()}`, code: `IW-${uniqueSuffix()}`, address: null, branch_id: branchId, is_active: true, custom_fields: '{}' }).execute();
      const location = randomUUID();
      await db.insertInto('warehouse_locations').values({ id: location, warehouse_id: id, code: `L-${uniqueSuffix()}`, name: 'Main', is_active: true }).execute();
      return { id, location };
    };
    mainStore = await warehouse(main);
    otherStore = await warehouse(otherBranch);

    const unitId = randomUUID();
    await db.insertInto('units_of_measure').values({ id: unitId, name: `pc-${s}`, symbol: `pc${s}`, is_active: true, conversion_factor: '1' }).execute();
    const productId = randomUUID();
    await db
      .insertInto('products')
      .values({ id: productId, code: `IP-${s}`, name: `أسمنت ${s}`, unit_of_measure_id: unitId, tracking_type: 'none', item_type: 'stock', is_active: true, track_variants: false })
      .execute();
    variantId = randomUUID();
    await db.insertInto('product_variants').values({ id: variantId, product_id: productId, sku: `IP-${s}`, barcode: `BC${s}`, is_active: true }).execute();

    // 260 movements in the main branch's store (every 4th an 'out'), one a day back from 2026-11-30; 5 in the other branch.
    const movement = (i: number, store: { id: string; location: string }, type: string) => {
      const day = new Date(Date.UTC(2026, 10, 30));
      day.setUTCDate(day.getUTCDate() - (i % 300));
      return {
        id: randomUUID(),
        product_variant_id: variantId,
        location_id: store.location,
        warehouse_id: store.id,
        movement_type: type,
        quantity: '1',
        unit_cost_amount: '1000',
        unit_cost_currency: 'EGP',
        resulting_average_cost_amount: '1000',
        resulting_average_cost_currency: 'EGP',
        total_cost_amount: '1000',
        reference_type: null,
        reference_id: null,
        related_movement_id: null,
        stock_lot_id: null,
        notes: i === 7 ? `ملاحظة البحث ${s}` : null,
        created_by: null,
        movement_date: day.toISOString().slice(0, 10),
      };
    };
    const rows = [
      ...Array.from({ length: MAIN_MOVEMENTS }, (_, i) => movement(i, mainStore, i % 4 === 0 ? 'out' : 'in')),
      ...Array.from({ length: OTHER_MOVEMENTS }, (_, i) => movement(i, otherStore, 'adjustment_increase')),
    ];
    await db.insertInto('stock_movements').values(rows).execute();

    // Adjustments: two drafts and a posted one in the main store, a posted one in the other branch's store.
    const adjustment = async (key: string, store: { id: string; location: string }, status: string, date: string) => {
      await db
        .insertInto('stock_adjustments')
        .values({ id: randomUUID(), adjustment_number: `IADJ-${key}-${s}`, status, warehouse_id: store.id, location_id: store.location, reason_id: null, adjustment_date: date, notes: null, created_by: null, posted_by: null, posted_at: null })
        .execute();
    };
    await adjustment('a1', mainStore, 'draft', '2026-11-01');
    await adjustment('a2', mainStore, 'draft', '2026-11-02');
    await adjustment('a3', mainStore, 'posted', '2026-11-03');
    await adjustment('o1', otherStore, 'posted', '2026-11-04');

    // Counts: two stocktakes (draft, posted) and an opening balance in the main store, a stocktake in the other branch.
    const count = async (key: string, kind: string, store: { id: string }, status: string, date: string | null) => {
      await db
        .insertInto('stock_counts')
        .values({ id: randomUUID(), count_number: `ICNT-${key}-${s}`, kind, warehouse_id: store.id, status, count_date: date, notes: null, created_by: null, posted_by: null, posted_at: null })
        .execute();
    };
    await count('t1', 'stocktake', mainStore, 'draft', '2026-11-10');
    await count('t2', 'stocktake', mainStore, 'posted', '2026-11-11');
    await count('op', 'opening', mainStore, 'posted', '2026-01-01');
    await count('o1', 'stocktake', otherStore, 'cancelled', '2026-11-12');

    // Landed costs: two by value, one by quantity, 100.00 / 250.00 / 50.00.
    for (const [method, amount] of [['by_value', '10000'], ['by_value', '25000'], ['by_quantity', '5000']] as const) {
      await db
        .insertInto('landed_costs')
        .values({ id: randomUUID(), total_cost_amount: amount, total_cost_currency: 'EGP', allocation_method: method, reference_type: null, reference_id: null, notes: `شحن ${s}`, created_by: null })
        .execute();
    }

    // Audit log: 120 entries on this test's own entity type.
    for (let i = 0; i < 120; i += 1) {
      await auditLogs.record(db, { userId: null, action: i % 3 === 0 ? 'deleted' : 'updated', entityType: `paged_${s}`, entityId: randomUUID(), metadata: {} });
    }
  });

  afterAll(async () => {
    await db.destroy();
  });

  describe('stock movements', () => {
    it('pages past the old 200-row default with the whole result counted per type, newest first', async () => {
      const page = await movements.listPage(db, {}, { productVariantId: variantId }, all, { limit: 100, offset: 200 });
      expect(page.total).toBe(MAIN_MOVEMENTS + OTHER_MOVEMENTS);
      expect(page.rows).toHaveLength(MAIN_MOVEMENTS + OTHER_MOVEMENTS - 200);
      expect(page.statusCounts).toEqual({ all: 265, in: 195, out: 65, adjustment_increase: 5 });
      expect(page.rows[0]).toMatchObject({ productName: `أسمنت ${s}`, sku: `IP-${s}`, productVariantId: variantId });
      const first = await movements.listPage(db, {}, { productVariantId: variantId }, all, { limit: 50, offset: 0 });
      const dates = first.rows.map((m) => m.movementDate);
      expect(dates).toEqual([...dates].sort().reverse());
      expect(dates[0]).toBe('2026-11-30');
    });

    it('filters by type tab, warehouse, date and search (item name folded, barcode, notes)', async () => {
      const outs = await movements.listPage(db, { status: 'out' }, { productVariantId: variantId }, all, { limit: 200, offset: 0 });
      expect(outs.total).toBe(65);
      expect(outs.rows.every((m) => m.movementType === 'out')).toBe(true);
      // The tab counts ignore the tab itself.
      expect(outs.statusCounts.all).toBe(265);
      const other = await movements.listPage(db, {}, { productVariantId: variantId, warehouseId: otherStore.id }, all, { limit: 50, offset: 0 });
      expect(other.total).toBe(OTHER_MOVEMENTS);
      const oneDay = await movements.listPage(db, { fromDate: '2026-11-30', toDate: '2026-11-30' }, { productVariantId: variantId }, all, { limit: 50, offset: 0 });
      expect(oneDay.rows.every((m) => m.movementDate === '2026-11-30')).toBe(true);
      expect(oneDay.total).toBe(2);
      // "اسمنت" finds "أسمنت"; the barcode and the notes are searched too.
      expect((await movements.listPage(db, { q: `اسمنت ${s}` }, {}, all, { limit: 1, offset: 0 })).total).toBe(265);
      expect((await movements.listPage(db, { q: `BC${s}` }, {}, all, { limit: 1, offset: 0 })).total).toBe(265);
      const noted = await movements.listPage(db, { q: `ملاحظة البحث ${s}` }, {}, all, { limit: 50, offset: 0 });
      expect(noted.rows.map((m) => m.notes)).toEqual([`ملاحظة البحث ${s}`]);
    });

    it("limits a branch user to the movements of its branch's warehouses", async () => {
      const page = await movements.listPage(db, {}, { productVariantId: variantId }, otherOnly, { limit: 50, offset: 0 });
      expect(page.total).toBe(OTHER_MOVEMENTS);
      expect(page.rows.every((m) => m.warehouseId === otherStore.id)).toBe(true);
      const branch = await movements.listPage(db, { branchId: main }, { productVariantId: variantId }, all, { limit: 1, offset: 0 });
      expect(branch.total).toBe(MAIN_MOVEMENTS);
      // The plain list has no cap.
      expect(await movements.list(db, { productVariantId: variantId })).toHaveLength(MAIN_MOVEMENTS + OTHER_MOVEMENTS);
    });

  });

  describe('stock adjustments', () => {
    it('pages with status counts, warehouse / date filters and the branch rule', async () => {
      const page = await adjustments.listPage(db, { q: s }, {}, all, { limit: 50, offset: 0 });
      expect(page.total).toBe(4);
      expect(page.statusCounts).toEqual({ all: 4, draft: 2, posted: 2 });
      expect(page.rows.map((a) => a.adjustmentNumber)).toEqual([`IADJ-o1-${s}`, `IADJ-a3-${s}`, `IADJ-a2-${s}`, `IADJ-a1-${s}`]);
      const drafts = await adjustments.listPage(db, { q: s, status: 'draft' }, {}, all, { limit: 50, offset: 0 });
      expect(drafts.rows.map((a) => a.status)).toEqual(['draft', 'draft']);
      const store = await adjustments.listPage(db, { q: s }, { warehouseId: mainStore.id }, all, { limit: 50, offset: 0 });
      expect(store.total).toBe(3);
      const dated = await adjustments.listPage(db, { q: s, fromDate: '2026-11-02', toDate: '2026-11-03' }, {}, all, { limit: 50, offset: 0 });
      expect(dated.rows.map((a) => a.adjustmentDate)).toEqual(['2026-11-03', '2026-11-02']);
      const other = await adjustments.listPage(db, { q: s }, {}, otherOnly, { limit: 50, offset: 0 });
      expect(other.rows.map((a) => a.adjustmentNumber)).toEqual([`IADJ-o1-${s}`]);
    });
  });

  describe('stock counts', () => {
    it('pages one kind with status counts, filters and the branch rule', async () => {
      const stocktakes = await counts.listPage(db, { q: s }, { kind: 'stocktake' }, all, { limit: 50, offset: 0 });
      expect(stocktakes.total).toBe(3);
      expect(stocktakes.statusCounts).toEqual({ all: 3, draft: 1, posted: 1, cancelled: 1 });
      const opening = await counts.listPage(db, { q: s }, { kind: 'opening' }, all, { limit: 50, offset: 0 });
      expect(opening.rows.map((c) => c.countNumber)).toEqual([`ICNT-op-${s}`]);
      const posted = await counts.listPage(db, { q: s, status: 'posted' }, { kind: 'stocktake' }, all, { limit: 50, offset: 0 });
      expect(posted.rows.map((c) => c.countNumber)).toEqual([`ICNT-t2-${s}`]);
      const dated = await counts.listPage(db, { q: s, fromDate: '2026-11-11' }, { kind: 'stocktake' }, all, { limit: 50, offset: 0 });
      expect(dated.total).toBe(2);
      const store = await counts.listPage(db, { q: s }, { warehouseId: otherStore.id }, all, { limit: 50, offset: 0 });
      expect(store.total).toBe(1);
      const other = await counts.listPage(db, { q: s }, {}, otherOnly, { limit: 50, offset: 0 });
      expect(other.rows.map((c) => c.countNumber)).toEqual([`ICNT-o1-${s}`]);
    });
  });

  describe('landed costs', () => {
    it('pages with allocation-method tabs and cost totals of the whole result', async () => {
      const page = await landedCosts.listPage(db, { q: `شحن ${s}` }, all, { limit: 2, offset: 0 });
      expect(page.total).toBe(3);
      expect(page.rows).toHaveLength(2);
      expect(page.rows.every((row) => Array.isArray(row.allocations))).toBe(true);
      expect(page.statusCounts).toEqual({ all: 3, by_value: 2, by_quantity: 1 });
      expect(page.totals).toEqual([{ currency: 'EGP', count: 3, totalMinorUnits: '40000', outstandingMinorUnits: '0' }]);
      const byValue = await landedCosts.listPage(db, { q: `شحن ${s}`, status: 'by_value' }, all, { limit: 50, offset: 0 });
      expect(byValue.totals[0]?.totalMinorUnits).toBe('35000');
    });
  });

  describe('audit log', () => {
    it('counts every matching entry for the page count', async () => {
      const service = new AuditLogsService(auditLogs);
      const page = await service.page(db, { entityType: `paged_${s}` }, 50, 100);
      expect(page.total).toBe(120);
      expect(page.items).toHaveLength(20);
      expect((await service.page(db, { entityType: `paged_${s}`, action: 'deleted' }, 50, 0)).total).toBe(40);
    });
  });

  // Last: its adjustment and count sit in the main store, whose name the adjustment / count searches above match.
  describe('stock movements by document number', () => {
    it("finds movements by their source document's number (adjustment, count, van settlement)", async () => {
      // A product and documents of their own (own suffix), so the other tests' counts stay as they are.
      const r = uniqueSuffix();
      const product = randomUUID();
      const unit = (
        await db
          .selectFrom('product_variants as v')
          .innerJoin('products as p', 'p.id', 'v.product_id')
          .select('p.unit_of_measure_id')
          .where('v.id', '=', variantId)
          .executeTakeFirstOrThrow()
      ).unit_of_measure_id;
      await db.insertInto('products').values({ id: product, code: `IR-${r}`, name: `مرجع ${r}`, unit_of_measure_id: unit, tracking_type: 'none', item_type: 'stock', is_active: true, track_variants: false }).execute();
      const variant = randomUUID();
      await db.insertInto('product_variants').values({ id: variant, product_id: product, sku: `IR-${r}`, barcode: null, is_active: true }).execute();
      const adjustmentId = randomUUID();
      await db
        .insertInto('stock_adjustments')
        .values({ id: adjustmentId, adjustment_number: `RADJ-${r}`, status: 'posted', warehouse_id: mainStore.id, location_id: mainStore.location, reason_id: null, adjustment_date: '2026-11-20', notes: null, created_by: null, posted_by: null, posted_at: null })
        .execute();
      const countId = randomUUID();
      await db
        .insertInto('stock_counts')
        .values({ id: countId, count_number: `RCNT-${r}`, kind: 'opening', warehouse_id: mainStore.id, status: 'posted', count_date: '2026-01-01', notes: null, created_by: null, posted_by: null, posted_at: null })
        .execute();
      const ref = (referenceType: string, referenceId: string) => ({
        id: randomUUID(),
        product_variant_id: variant,
        location_id: mainStore.location,
        warehouse_id: mainStore.id,
        movement_type: 'adjustment_increase',
        quantity: '1',
        unit_cost_amount: '1000',
        unit_cost_currency: 'EGP',
        resulting_average_cost_amount: '1000',
        resulting_average_cost_currency: 'EGP',
        total_cost_amount: '1000',
        reference_type: referenceType,
        reference_id: referenceId,
        related_movement_id: null,
        stock_lot_id: null,
        notes: null,
        created_by: null,
        movement_date: '2026-11-20',
      });
      // Two lines of the adjustment, the opening balance, and a movement whose type points at a stock count's id
      // under another type (it must not match the count's number).
      await db.insertInto('stock_movements').values([ref('stock_adjustment', adjustmentId), ref('stock_adjustment', adjustmentId), ref('opening_balance', countId), ref('delivery', countId)]).execute();

      const byAdjustment = await movements.listPage(db, { q: `radj-${r}` }, {}, all, { limit: 50, offset: 0 });
      expect(byAdjustment.total).toBe(2);
      expect(byAdjustment.rows.every((m) => m.referenceId === adjustmentId)).toBe(true);
      const byCount = await movements.listPage(db, { q: `RCNT-${r}` }, {}, all, { limit: 50, offset: 0 });
      expect(byCount.rows.map((m) => m.referenceType)).toEqual(['opening_balance']);
      // The item search still works alongside.
      expect((await movements.listPage(db, { q: `مرجع ${r}` }, {}, all, { limit: 1, offset: 0 })).total).toBe(4);
    });
  });
});
