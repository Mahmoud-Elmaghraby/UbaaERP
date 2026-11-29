import { randomUUID } from 'node:crypto';
import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../src/database/tenant/kysely-client';
import { KyselyPurchaseOrderRepository } from '../../src/modules/purchases/infrastructure/persistence/kysely-purchase-order.repository';
import { KyselyGoodsReceiptRepository } from '../../src/modules/purchases/infrastructure/persistence/kysely-goods-receipt.repository';
import { KyselyPurchaseReturnRepository } from '../../src/modules/purchases/infrastructure/persistence/kysely-purchase-return.repository';
import { KyselyPurchaseRequisitionRepository } from '../../src/modules/purchases/infrastructure/persistence/kysely-purchase-requisition.repository';
import { KyselyRfqRepository } from '../../src/modules/purchases/infrastructure/persistence/kysely-rfq.repository';
import { KyselySupplierPaymentRepository } from '../../src/modules/purchases/infrastructure/persistence/kysely-supplier-payment.repository';
import { KyselySupplierRepository } from '../../src/modules/purchases/infrastructure/persistence/kysely-supplier.repository';
import { PurchaseInvoiceRegisterService } from '../../src/modules/purchases/application/services/purchase-invoice-register.service';
import { IssuedChequesService } from '../../src/modules/purchases/application/services/issued-cheques.service';
import type { ListScope } from '../../src/shared/list-scope/list-scope';
import { localIsoDate } from '../../src/shared/time/local-date';
import { mainBranchId, openIntegrationDb, uniqueSuffix } from './tenant-db';

/**
 * Gap #59 phase 3: the purchases lists page in SQL — newest first, the whole result's size, a count per status
 * without the status filter, date / branch / supplier / search filters and the branch limit. Every query is narrowed
 * to this test's rows (search by its suffix or its suppliers) — the shared integration schema holds other suites' rows.
 */
describe('Purchases lists, server-paged (integration, real Postgres)', () => {
  let db: Kysely<TenantDatabase>;
  let main: string;
  let otherBranch: string;
  let supplier: string;
  let otherSupplier: string;
  let s: string;
  const all: ListScope = { branchIds: null, mainBranchId: null };
  const wide = { limit: 50, offset: 0 };
  const po: Record<string, string> = {};
  const gr: Record<string, string> = {};
  const rt: Record<string, string> = {};
  const sp: Record<string, string> = {};
  const notes: Record<string, string> = {};
  const req: Record<string, string> = {};
  const rfq: Record<string, string> = {};
  const today = localIsoDate();
  const shift = (days: number) => {
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  };

  beforeAll(async () => {
    db = openIntegrationDb();
    s = uniqueSuffix();
    main = await mainBranchId(db);
    otherBranch = randomUUID();
    await db.insertInto('branches').values({ id: otherBranch, name: `PB ${s}`, code: `PB-${s}`, address: null, is_active: true, custom_fields: '{}' }).execute();
    const newSupplier = async (name: string, active = true) => {
      const id = randomUUID();
      await db.insertInto('suppliers').values({ id, name, code: `PS-${uniqueSuffix()}`, default_currency: 'EGP', is_active: active, custom_fields: '{}' }).execute();
      return id;
    };
    supplier = await newSupplier(`مورد القوائم ${s}`);
    otherSupplier = await newSupplier(`مورد تاني ${s}`, false);

    const order = async (key: string, supplierId: string, status: string, createdAt: string, branchId: string | null) => {
      const id = randomUUID();
      await db
        .insertInto('purchase_orders')
        .values({ id, po_number: `LPO-${key}-${s}`, supplier_id: supplierId, status, custom_fields: '{}', branch_id: branchId, created_at: new Date(createdAt) })
        .execute();
      po[key] = id;
    };
    await order('a', supplier, 'confirmed', '2026-10-01T08:00:00Z', null);
    await order('b', supplier, 'draft', '2026-10-02T08:00:00Z', null);
    await order('c', otherSupplier, 'confirmed', '2026-10-03T08:00:00Z', otherBranch);

    const warehouse = async (branchId: string) => {
      const id = randomUUID();
      await db.insertInto('warehouses').values({ id, name: `PW ${uniqueSuffix()}`, code: `PW-${uniqueSuffix()}`, address: null, branch_id: branchId, is_active: true, custom_fields: '{}' }).execute();
      return id;
    };
    const mainWarehouse = await warehouse(main);
    const otherWarehouse = await warehouse(otherBranch);
    const receipt = async (key: string, orderId: string, warehouseId: string, status: string, date: string) => {
      const id = randomUUID();
      await db
        .insertInto('goods_receipts')
        .values({ id, receipt_number: `LGR-${key}-${s}`, purchase_order_id: orderId, warehouse_id: warehouseId, status, received_date: date, notes: null, custom_fields: '{}', created_at: new Date(`${date}T09:00:00Z`) })
        .execute();
      gr[key] = id;
    };
    await receipt('a', po.a!, mainWarehouse, 'confirmed', '2026-10-04');
    await receipt('c', po.c!, otherWarehouse, 'draft', '2026-10-05');

    const purchaseReturn = async (key: string, receiptId: string, supplierId: string, warehouseId: string, status: string, date: string, branchId: string | null) => {
      const id = randomUUID();
      await db
        .insertInto('purchase_returns')
        .values({ id, return_number: `LPR-${key}-${s}`, goods_receipt_id: receiptId, supplier_id: supplierId, warehouse_id: warehouseId, status, return_date: date, notes: null, custom_fields: '{}', branch_id: branchId, created_at: new Date(`${date}T10:00:00Z`) })
        .execute();
      rt[key] = id;
    };
    await purchaseReturn('a', gr.a!, supplier, mainWarehouse, 'confirmed', '2026-10-06', null);
    await purchaseReturn('c', gr.c!, otherSupplier, otherWarehouse, 'draft', '2026-10-07', otherBranch);
    notes.ret = randomUUID();
    await db
      .insertInto('purchase_debit_notes')
      .values({ id: notes.ret, debit_note_number: `LDN-${s}`, purchase_return_id: rt.a!, supplier_id: supplier, debit_note_date: '2026-10-06', currency: 'EGP', branch_id: null, total_currency: 'EGP', grand_total: '250', created_at: new Date('2026-10-06T11:00:00Z') })
      .execute();
    notes.fin = randomUUID();
    await db
      .insertInto('financial_debit_notes')
      .values({ id: notes.fin, note_number: `LFDN-${s}`, supplier_id: otherSupplier, branch_id: otherBranch, status: 'draft', note_date: '2026-10-08', reason: 'discount', purchase_invoice_id: null, currency: 'EGP', total_amount: '120', reference: null, notes: null, created_by_user_id: null, created_at: new Date('2026-10-08T11:00:00Z') })
      .execute();

    // Payments: cash posted; a cheque issued (due in 3 days) in the other branch; a cleared cheque.
    const payment = async (key: string, supplierId: string, status: string, amount: string, date: string, branchId: string | null, cheque?: { status: string; due: string }) => {
      const id = randomUUID();
      await db
        .insertInto('supplier_payments')
        .values({ id, payment_number: `LSP-${key}-${s}`, supplier_id: supplierId, status, payment_date: date, payment_method: cheque ? 'check' : 'cash', reference_number: null, amount_amount: amount, amount_currency: 'EGP', treasury_id: null, notes: null, custom_fields: '{}', branch_id: branchId, created_at: new Date(`${date}T12:00:00Z`), ...(cheque ? { cheque_number: `PCH-${key}-${s}`, cheque_due_date: cheque.due, cheque_status: cheque.status } : {}) } as never)
        .execute();
      sp[key] = id;
    };
    await payment('a', supplier, 'posted', '1000', '2026-10-09', null);
    await payment('b', otherSupplier, 'posted', '400', '2026-10-10', otherBranch, { status: 'issued', due: shift(3) });
    await payment('c', supplier, 'posted', '300', '2026-10-11', null, { status: 'cleared', due: '2026-01-01' });

    // Requisitions and RFQs.
    const role = await db.selectFrom('roles').select('id').executeTakeFirstOrThrow();
    const user = randomUUID();
    await db.insertInto('users').values({ id: user, email: `req-${s}@x.test`, full_name: `طالب ${s}`, password_hash: 'x', role_id: role.id, is_active: true } as never).execute();
    const requisition = async (key: string, status: string, branchId: string | null) => {
      const id = randomUUID();
      await db
        .insertInto('purchase_requisitions')
        .values({ id, requisition_number: `LRQ-${key}-${s}`, requested_by: user, branch_id: branchId, status, needed_by_date: null, notes: null, custom_fields: '{}' })
        .execute();
      req[key] = id;
    };
    await requisition('a', 'approved', null);
    await requisition('b', 'draft', otherBranch);
    rfq.a = randomUUID();
    await db.insertInto('request_for_quotations').values({ id: rfq.a, rfq_number: `LRFQ-${s}`, source_requisition_id: req.a!, status: 'sent', notes: null, custom_fields: '{}' }).execute();
  });

  afterAll(async () => {
    await db.destroy();
  });

  it('purchase orders: newest first, supplier name, status counts, branch and supplier filters', async () => {
    const repo = new KyselyPurchaseOrderRepository();
    const result = await repo.listPage(db, { q: s }, all, { limit: 2, offset: 0 });
    expect(result.rows.map((r) => r.id)).toEqual([po.c, po.b]);
    expect(result.total).toBe(3);
    expect(result.statusCounts).toEqual({ all: 3, confirmed: 2, draft: 1 });
    expect(result.rows[1]!.supplierName).toBe(`مورد القوائم ${s}`);
    expect((await repo.listPage(db, { q: s, partyId: supplier }, all, wide)).total).toBe(2);
    const limited = await repo.listPage(db, { q: s }, { branchIds: [main], mainBranchId: main }, wide);
    expect(limited.rows.map((r) => r.id)).toEqual([po.b, po.a]);
    expect((await repo.listPage(db, { q: `LPO-a-${s}` }, all, wide)).rows.map((r) => r.id)).toEqual([po.a]);
  });

  it('goods receipts: the branch is the warehouse’s; order, supplier and warehouse come with each row', async () => {
    const repo = new KyselyGoodsReceiptRepository();
    const result = await repo.listPage(db, { q: s }, all, wide);
    expect(result.rows.map((r) => r.id)).toEqual([gr.c, gr.a]);
    expect(result.rows[1]).toMatchObject({ purchaseOrderNumber: `LPO-a-${s}`, supplierName: `مورد القوائم ${s}` });
    const limited = await repo.listPage(db, { q: s }, { branchIds: [otherBranch], mainBranchId: main }, wide);
    expect(limited.rows.map((r) => r.id)).toEqual([gr.c]);
    const dated = await repo.listPage(db, { q: s, fromDate: '2026-10-04', toDate: '2026-10-04' }, all, wide);
    expect(dated.rows.map((r) => r.id)).toEqual([gr.a]);
  });

  it('purchase returns: the debit note value and totals of the whole result', async () => {
    const repo = new KyselyPurchaseReturnRepository();
    const result = await repo.listPage(db, { q: s }, all, wide);
    expect(result.rows.map((r) => r.id)).toEqual([rt.c, rt.a]);
    expect(result.rows[1]).toMatchObject({ receiptNumber: `LGR-a-${s}`, totalMinorUnits: '250', currency: 'EGP' });
    expect(result.totals).toEqual([{ currency: 'EGP', count: 1, totalMinorUnits: '250', outstandingMinorUnits: '0' }]);
    expect(result.statusCounts).toEqual({ all: 2, confirmed: 1, draft: 1 });
  });

  it('debit notes: both kinds merged, counts by kind, totals, branch limit', async () => {
    const register = new PurchaseInvoiceRegisterService();
    const result = await register.debitNotePage(db, { q: s }, all, wide);
    expect(result.items.map((r) => r.id)).toEqual([notes.fin, notes.ret]);
    expect(result.items[1]).toMatchObject({ kind: 'return', source: `LPR-a-${s}`, status: null, totalMinorUnits: '250', date: '2026-10-06' });
    expect(result.items[0]).toMatchObject({ kind: 'financial', source: 'discount', status: 'draft', totalMinorUnits: '120' });
    expect(result.statusCounts).toEqual({ all: 2, return: 1, financial: 1 });
    expect(result.totals).toEqual([{ currency: 'EGP', count: 2, totalMinorUnits: '370', outstandingMinorUnits: '0' }]);
    const limited = await register.debitNotePage(db, { q: s }, { branchIds: [main], mainBranchId: main }, wide);
    expect(limited.items.map((r) => r.id)).toEqual([notes.ret]);
  });

  it('supplier payments and issued cheques', async () => {
    const repo = new KyselySupplierPaymentRepository();
    const result = await repo.listPage(db, { q: `LSP-` , partyId: supplier }, all, wide);
    expect(result.rows.map((r) => r.id)).toEqual([sp.c, sp.a]);
    expect(result.totals).toEqual([{ currency: 'EGP', count: 2, totalMinorUnits: '1300', outstandingMinorUnits: '0' }]);
    expect(result.rows[0]!.supplierName).toBe(`مورد القوائم ${s}`);

    const cheques = new IssuedChequesService();
    const page = await cheques.page(db, { q: `PCH-` }, { branchIds: null, mainBranchId: main }, wide);
    const mine = page.items.filter((r) => r.chequeNumber?.endsWith(s));
    expect(mine.map((r) => r.id)).toEqual([sp.c, sp.b]); // soonest due first
    const issued = await cheques.page(db, { q: `-${s}`, status: 'issued' }, all, wide);
    expect(issued.items.map((r) => r.id)).toEqual([sp.b]);
    expect(issued.statusCounts).toMatchObject({ all: 2, issued: 1, cleared: 1 });
    expect(await cheques.summary(db, { branchIds: [otherBranch], mainBranchId: main })).toEqual([
      { currency: 'EGP', openCount: 1, openMinorUnits: '400', dueSoonMinorUnits: '400', overdueMinorUnits: '0' },
    ]);
  });

  it('requisitions (requester name, branch) and RFQs (source requisition)', async () => {
    const requisitions = new KyselyPurchaseRequisitionRepository();
    const result = await requisitions.listPage(db, { q: s }, all, wide);
    expect(result.rows.map((r) => r.id).sort()).toEqual([req.a, req.b].sort());
    expect(result.rows[0]!.requesterName).toBe(`طالب ${s}`);
    expect(result.statusCounts).toEqual({ all: 2, approved: 1, draft: 1 });
    const limited = await requisitions.listPage(db, { q: s }, { branchIds: [otherBranch], mainBranchId: main }, wide);
    expect(limited.rows.map((r) => r.id)).toEqual([req.b]);

    const rfqs = new KyselyRfqRepository();
    const found = await rfqs.listPage(db, { q: `LRQ-a-${s}` }, all, wide);
    expect(found.rows.map((r) => r.id)).toEqual([rfq.a]);
    expect(found.rows[0]!.requisitionNumber).toBe(`LRQ-a-${s}`);
  });

  it('suppliers: by name, active / inactive counts', async () => {
    const repo = new KyselySupplierRepository();
    const result = await repo.listPage(db, { q: s }, all, wide);
    expect(result.rows.map((r) => r.id)).toEqual([supplier, otherSupplier]); // «مورد القوائم» before «مورد تاني»
    expect(result.statusCounts).toEqual({ all: 2, active: 1, inactive: 1 });
    expect((await repo.listPage(db, { q: s, status: 'inactive' }, all, wide)).rows.map((r) => r.id)).toEqual([otherSupplier]);
  });
});
