import { randomUUID } from 'node:crypto';
import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../src/database/tenant/kysely-client';
import { TreasuryVouchersService } from '../../src/modules/treasury/application/treasury-vouchers.service';
import { KyselyStockTransferRepository } from '../../src/modules/inventory/infrastructure/persistence/kysely-stock-transfer.repository';
import type { ListScope } from '../../src/shared/list-scope/list-scope';
import { mainBranchId, openIntegrationDb, uniqueSuffix } from './tenant-db';

/**
 * Gap #59 follow-up (the two-month Alomda simulation): treasury vouchers, van loads and stock transfers page in SQL.
 * The voucher list used to stop silently at 1,000 rows; a rep's van-load list must hold only his van's loads, in SQL.
 * Every query is narrowed to this test's rows (its treasuries / warehouses) — the shared schema holds other suites' rows.
 */
describe('More server-paged lists (integration, real Postgres)', () => {
  let db: Kysely<TenantDatabase>;
  let main: string;
  let otherBranch: string;
  let s: string;
  const all: ListScope = { branchIds: null, mainBranchId: null };
  // Only the page / list methods are exercised: they use none of the service's collaborators.
  const vouchers = new TreasuryVouchersService(null as never, null as never, null as never, null as never);
  const transfers = new KyselyStockTransferRepository();

  let mainTreasury: string;
  let otherTreasury: string;
  const VOUCHERS = 1_050;

  let otherStore: string;
  let vanA: string;
  let vanB: string;

  beforeAll(async () => {
    db = openIntegrationDb();
    s = uniqueSuffix();
    main = await mainBranchId(db);
    otherBranch = randomUUID();
    await db.insertInto('branches').values({ id: otherBranch, name: `MB ${s}`, code: `MB-${s}`, address: null, is_active: true, custom_fields: '{}' }).execute();

    const treasury = async (branchId: string) => {
      const id = randomUUID();
      await db.insertInto('treasuries').values({ id, code: `MT-${uniqueSuffix()}`, name: `خزينة ${s} ${uniqueSuffix()}`, currency: 'EGP', branch_id: branchId, bank_name: null, account_number: null, iban: null, chart_of_account_id: null, opening_balance_date: null, notes: null }).execute();
      return id;
    };
    mainTreasury = await treasury(main);
    otherTreasury = await treasury(otherBranch);

    const category = async (kind: 'expense' | 'income') => {
      const id = randomUUID();
      await db.insertInto('treasury_categories').values({ id, kind, name: `بند ${kind} ${s}`, chart_of_account_id: null }).execute();
      return id;
    };
    const expenseItem = await category('expense');
    const incomeItem = await category('income');

    // 1,050 vouchers on one treasury: every 3rd an income, every 10th cancelled, 100.00 each, one a day back from 2026-11-30.
    const rows = Array.from({ length: VOUCHERS }, (_, i) => {
      const day = new Date(Date.UTC(2026, 10, 30));
      day.setUTCDate(day.getUTCDate() - (i % 400));
      return {
        id: randomUUID(),
        voucher_number: `MV-${s}-${String(i).padStart(4, '0')}`,
        kind: i % 3 === 0 ? 'income' : 'expense',
        status: i % 10 === 0 ? 'cancelled' : 'posted',
        voucher_date: day.toISOString().slice(0, 10),
        treasury_id: mainTreasury,
        to_treasury_id: null,
        category_id: i % 3 === 0 ? incomeItem : expenseItem,
        amount: '10000',
        currency: 'EGP',
        counterparty: i === 7 ? `مورد البحث ${s}` : null,
        description: null,
        reference: null,
        created_by_user_id: null,
        cancelled_at: null,
        cancel_reason: null,
        branch_id: main,
      };
    });
    for (let i = 0; i < rows.length; i += 500) await db.insertInto('treasury_vouchers').values(rows.slice(i, i + 500)).execute();
    // A transfer from the other branch's treasury into the main one (incoming, gap #102).
    await db
      .insertInto('treasury_vouchers')
      .values({ id: randomUUID(), voucher_number: `MV-${s}-IN`, kind: 'transfer', status: 'posted', voucher_date: '2026-11-30', treasury_id: otherTreasury, to_treasury_id: mainTreasury, category_id: null, amount: '50000', currency: 'EGP', counterparty: null, description: null, reference: null, created_by_user_id: null, cancelled_at: null, cancel_reason: null, branch_id: otherBranch })
      .execute();

    const warehouse = async (branchId: string, kind: 'standard' | 'van') => {
      const id = randomUUID();
      await db.insertInto('warehouses').values({ id, name: `MW ${s} ${uniqueSuffix()}`, code: `MW-${uniqueSuffix()}`, address: null, branch_id: branchId, is_active: true, custom_fields: '{}', kind }).execute();
      const location = randomUUID();
      await db.insertInto('warehouse_locations').values({ id: location, warehouse_id: id, code: `L-${uniqueSuffix()}`, name: 'Main', is_active: true }).execute();
      return { id, location };
    };
    const storeW = await warehouse(main, 'standard');
    const otherStoreW = await warehouse(otherBranch, 'standard');
    const vanAW = await warehouse(main, 'van');
    const vanBW = await warehouse(main, 'van');
    otherStore = otherStoreW.id;
    vanA = vanAW.id;
    vanB = vanBW.id;
    const transfer = async (key: string, from: { id: string; location: string }, to: { id: string; location: string }, status: string, date: string) => {
      await db
        .insertInto('stock_transfers')
        .values({ id: randomUUID(), transfer_number: `MTR-${key}-${s}`, status, from_warehouse_id: from.id, from_location_id: from.location, to_warehouse_id: to.id, to_location_id: to.location, transfer_date: date, notes: null, created_by: null })
        .execute();
    };
    await transfer('a1', storeW, vanAW, 'draft', '2026-11-01');
    await transfer('a2', storeW, vanAW, 'received', '2026-11-02');
    await transfer('b1', storeW, vanBW, 'in_transit', '2026-11-03');
    await transfer('s1', storeW, otherStoreW, 'in_transit', '2026-11-04');
    await transfer('s2', otherStoreW, storeW, 'draft', '2026-11-05');
  });

  afterAll(async () => {
    await db.destroy();
  });

  describe('treasury vouchers', () => {
    it('pages past the old 1,000-row cap with the whole result counted and totalled', async () => {
      const page = await vouchers.page(db, { treasuryId: mainTreasury }, all, { limit: 100, offset: 1_000 });
      expect(page.total).toBe(VOUCHERS + 1);
      expect(page.rows).toHaveLength(VOUCHERS + 1 - 1_000);
      const cancelled = Math.ceil(VOUCHERS / 10);
      expect(page.statusCounts.cancelled).toBe(cancelled);
      expect(page.statusCounts.all).toBe(VOUCHERS + 1);
      expect(page.statusCounts.transfer).toBe(1);
      // Cancelled vouchers count 0 in the totals.
      expect(page.totals).toEqual([
        { currency: 'EGP', count: VOUCHERS + 1, totalMinorUnits: String((VOUCHERS - cancelled) * 10_000 + 50_000), outstandingMinorUnits: '0' },
      ]);
      // The plain list has no cap either.
      expect(await vouchers.list(db, { treasuryId: mainTreasury })).toHaveLength(VOUCHERS + 1);
    });

    it('filters by tab (kind of posted / cancelled), date and search, newest first', async () => {
      const expenses = await vouchers.page(db, { treasuryId: mainTreasury, status: 'expense' }, all, { limit: 5, offset: 0 });
      expect(expenses.rows.every((v) => v.kind === 'expense' && v.status === 'posted')).toBe(true);
      expect(expenses.rows.map((v) => v.voucherDate)).toEqual([...expenses.rows.map((v) => v.voucherDate)].sort().reverse());
      const cancelled = await vouchers.page(db, { treasuryId: mainTreasury, status: 'cancelled' }, all, { limit: 200, offset: 0 });
      expect(cancelled.total).toBe(Math.ceil(VOUCHERS / 10));
      expect(cancelled.totals[0]?.totalMinorUnits).toBe('0');
      const oneDay = await vouchers.page(db, { treasuryId: mainTreasury, fromDate: '2026-11-30', toDate: '2026-11-30' }, all, { limit: 50, offset: 0 });
      expect(oneDay.rows.every((v) => v.voucherDate === '2026-11-30')).toBe(true);
      const search = await vouchers.page(db, { treasuryId: mainTreasury, q: `مورد البحث ${s}` }, all, { limit: 50, offset: 0 });
      expect(search.rows.map((v) => v.voucherNumber)).toEqual([`MV-${s}-0007`]);
    });

    it("limits a branch user to the branch's vouchers plus transfers sent into its treasuries", async () => {
      const otherOnly: ListScope = { branchIds: [otherBranch], mainBranchId: main };
      const other = await vouchers.page(db, { treasuryId: mainTreasury }, otherOnly, { limit: 50, offset: 0 });
      // The other branch only sent the transfer; it sees it, not the main branch's 1,050.
      expect(other.rows.map((v) => v.voucherNumber)).toEqual([`MV-${s}-IN`]);
      const mainOnly: ListScope = { branchIds: [main], mainBranchId: main };
      expect((await vouchers.page(db, { treasuryId: mainTreasury }, mainOnly, { limit: 1, offset: 0 })).total).toBe(VOUCHERS + 1);
    });
  });

  describe('van loads and stock transfers', () => {
    it("gives a rep only his own van's loads (toWarehouseId forced by the controller, applied in SQL)", async () => {
      const page = await transfers.listPage(db, { q: s }, { toWarehouseId: vanA, toVansOnly: true }, all, { limit: 50, offset: 0 });
      expect(page.rows.map((r) => r.transferNumber).sort()).toEqual([`MTR-a1-${s}`, `MTR-a2-${s}`]);
      expect(page.total).toBe(2);
      expect(page.statusCounts).toMatchObject({ all: 2, draft: 1, received: 1 });
      expect(page.rows.every((r) => r.toWarehouseId === vanA && r.fromWarehouseName && r.toWarehouseName)).toBe(true);
      // Staff: every van's loads, never a transfer into a plain warehouse.
      const staff = await transfers.listPage(db, { q: s }, { toVansOnly: true }, all, { limit: 50, offset: 0 });
      expect(staff.rows.map((r) => r.toWarehouseId).sort()).toEqual([vanA, vanA, vanB].sort());
    });

    it('filters transfers by status, warehouse and date, and shows a transfer in both branches', async () => {
      const inTransit = await transfers.listPage(db, { q: s, status: 'in_transit' }, {}, all, { limit: 50, offset: 0 });
      expect(inTransit.rows.map((r) => r.transferNumber).sort()).toEqual([`MTR-b1-${s}`, `MTR-s1-${s}`]);
      expect(inTransit.statusCounts.all).toBe(5);
      const fromOther = await transfers.listPage(db, { q: s }, { fromWarehouseId: otherStore }, all, { limit: 50, offset: 0 });
      expect(fromOther.rows.map((r) => r.transferNumber)).toEqual([`MTR-s2-${s}`]);
      const either = await transfers.listPage(db, { q: s }, { warehouseId: otherStore }, all, { limit: 50, offset: 0 });
      expect(either.total).toBe(2);
      const dated = await transfers.listPage(db, { q: s, fromDate: '2026-11-02', toDate: '2026-11-03' }, {}, all, { limit: 50, offset: 0 });
      expect(dated.rows.map((r) => r.transferDate).sort()).toEqual(['2026-11-02', '2026-11-03']);
      // A branch user sees what its branch sends or receives.
      const otherOnly: ListScope = { branchIds: [otherBranch], mainBranchId: main };
      const other = await transfers.listPage(db, { q: s }, {}, otherOnly, { limit: 50, offset: 0 });
      expect(other.rows.map((r) => r.transferNumber).sort()).toEqual([`MTR-s1-${s}`, `MTR-s2-${s}`]);
    });
  });
});
