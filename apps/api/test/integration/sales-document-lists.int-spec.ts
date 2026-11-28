import { randomUUID } from 'node:crypto';
import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../src/database/tenant/kysely-client';
import { KyselyQuotationRepository } from '../../src/modules/sales/infrastructure/persistence/kysely-quotation.repository';
import { KyselySalesOrderRepository } from '../../src/modules/sales/infrastructure/persistence/kysely-sales-order.repository';
import { KyselyDeliveryRepository } from '../../src/modules/sales/infrastructure/persistence/kysely-delivery.repository';
import { KyselySalesReturnRepository } from '../../src/modules/sales/infrastructure/persistence/kysely-sales-return.repository';
import type { ListScope } from '../../src/shared/list-scope/list-scope';
import { SalesRegisterService } from '../../src/modules/sales/application/services/sales-register.service';
import { ReceivedChequesService } from '../../src/modules/sales/application/services/received-cheques.service';
import type { OutboxWriterService } from '../../src/shared/outbox/application/services/outbox-writer.service';
import { KyselyCustomerRepository } from '../../src/modules/sales/infrastructure/persistence/kysely-customer.repository';
import { CustomerLedgerSource } from '../../src/modules/sales/infrastructure/statements/customer-ledger.source';
import { localIsoDate } from '../../src/shared/time/local-date';
import { mainBranchId, openIntegrationDb, uniqueSuffix } from './tenant-db';

/**
 * Gap #59 phase 3: the sales document lists page in SQL — newest first, the whole result's size, a count per status
 * without the status filter, date / branch / customer / search filters, and the branch and reps' own-records limits.
 * Every query is narrowed to this test's customers (the shared integration schema holds other suites' rows).
 */
describe('Sales document lists, server-paged (integration, real Postgres)', () => {
  let db: Kysely<TenantDatabase>;
  let main: string;
  let otherBranch: string;
  let rep: string;
  let customer: string;
  let otherCustomer: string;
  let s: string;
  const all: ListScope = { branchIds: null, mainBranchId: null };
  const page = { limit: 2, offset: 0 };
  const q: Record<string, string> = {};
  const so: Record<string, string> = {};
  const dl: Record<string, string> = {};
  const rt: Record<string, string> = {};
  const pay: Record<string, string> = {};
  const notes: Record<string, string> = {};
  const chq: Record<string, string> = {};
  const today = localIsoDate();
  const shift = (days: number) => {
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  };

  async function order(key: string, customerId: string, status: string, createdAt: string, branchId: string | null, repId: string | null = null) {
    const id = randomUUID();
    await db
      .insertInto('sales_orders')
      .values({ id, so_number: `LSO-${key}-${s}`, customer_id: customerId, source_quotation_id: null, status, currency: 'EGP', discount_type: null, discount_percentage: null, discount_fixed_amount: null, notes: null, custom_fields: '{}', branch_id: branchId, sales_rep_id: repId, created_at: new Date(createdAt) })
      .execute();
    so[key] = id;
    return id;
  }

  beforeAll(async () => {
    db = openIntegrationDb();
    s = uniqueSuffix();
    main = await mainBranchId(db);
    otherBranch = randomUUID();
    await db.insertInto('branches').values({ id: otherBranch, name: `LB ${s}`, code: `LB-${s}`, address: null, is_active: true, custom_fields: '{}' }).execute();
    rep = randomUUID();
    await db.insertInto('sales_reps').values({ id: rep, code: `LR-${s}`, name: 'Rep', phone: null, user_id: null, commission_percentage: null }).execute();
    const newCustomer = async (name: string, repId: string | null) => {
      const id = randomUUID();
      await db
        .insertInto('customers')
        .values({ id, name, code: `LC-${uniqueSuffix()}`, customer_type: 'business', contact_person: null, email: null, phone: null, address: null, tax_number: null, withholding_tax_rule_id: null, default_currency: 'EGP', payment_terms_days: null, notes: null, is_active: true, is_system_default: false, custom_fields: '{}', opening_balance_currency: null, opening_balance_date: null, sales_rep_id: repId })
        .execute();
      return id;
    };
    customer = await newCustomer(`عميل القوائم ${s}`, rep);
    otherCustomer = await newCustomer(`عميل تاني ${s}`, null);

    // Quotations: three for the rep's customer (one in another branch), one for the other customer.
    const quotation = async (key: string, customerId: string, status: string, createdAt: string, branchId: string | null) => {
      const id = randomUUID();
      await db
        .insertInto('quotations')
        .values({ id, quotation_number: `LQ-${key}-${s}`, customer_id: customerId, status, valid_until_date: null, notes: null, custom_fields: '{}', branch_id: branchId, created_at: new Date(createdAt) })
        .execute();
      q[key] = id;
    };
    await quotation('a', customer, 'draft', '2026-10-01T08:00:00Z', null);
    await quotation('b', customer, 'sent', '2026-10-05T08:00:00Z', null);
    await quotation('c', customer, 'draft', '2026-10-09T08:00:00Z', otherBranch);
    await quotation('d', otherCustomer, 'sent', '2026-10-10T08:00:00Z', null);

    // Orders: one on the rep directly for the other customer; invoiced amounts come from stored totals.
    await order('a', customer, 'confirmed', '2026-10-01T08:00:00Z', null);
    await order('b', otherCustomer, 'draft', '2026-10-02T08:00:00Z', null, rep);
    await order('c', otherCustomer, 'confirmed', '2026-10-03T08:00:00Z', otherBranch);
    await db
      .insertInto('sales_invoices')
      .values([
        { id: randomUUID(), invoice_number: `LI1-${s}`, sales_order_id: so.a!, status: 'posted', invoice_date: '2026-10-02', due_date: null, notes: null, custom_fields: '{}', sales_channel_id: null, external_reference: null, branch_id: null, total_currency: 'EGP', grand_total: '700' },
        { id: randomUUID(), invoice_number: `LI2-${s}`, sales_order_id: so.a!, status: 'cancelled', invoice_date: '2026-10-02', due_date: null, notes: null, custom_fields: '{}', sales_channel_id: null, external_reference: null, branch_id: null, total_currency: 'EGP', grand_total: '900' },
      ])
      .execute();

    // Deliveries: branch by warehouse.
    const warehouse = async (branchId: string) => {
      const id = randomUUID();
      await db.insertInto('warehouses').values({ id, name: `LW ${uniqueSuffix()}`, code: `LW-${uniqueSuffix()}`, address: null, branch_id: branchId, is_active: true, custom_fields: '{}' }).execute();
      return id;
    };
    const mainWarehouse = await warehouse(main);
    const otherWarehouse = await warehouse(otherBranch);
    const delivery = async (key: string, orderId: string, warehouseId: string, status: string, date: string) => {
      const id = randomUUID();
      await db
        .insertInto('deliveries')
        .values({ id, delivery_number: `LD-${key}-${s}`, sales_order_id: orderId, warehouse_id: warehouseId, status, delivery_date: date, notes: null, custom_fields: '{}', created_at: new Date(`${date}T09:00:00Z`) })
        .execute();
      dl[key] = id;
    };
    await delivery('a', so.a!, mainWarehouse, 'confirmed', '2026-10-02');
    await delivery('b', so.b!, mainWarehouse, 'draft', '2026-10-03');
    await delivery('c', so.c!, otherWarehouse, 'confirmed', '2026-10-04');

    // Returns: one with a credit note (stored total 300), one draft without.
    const salesReturn = async (key: string, deliveryId: string, status: string, date: string) => {
      const id = randomUUID();
      await db
        .insertInto('sales_returns')
        .values({ id, return_number: `LRT-${key}-${s}`, delivery_id: deliveryId, status, return_date: date, notes: null, custom_fields: '{}', branch_id: null, created_at: new Date(`${date}T10:00:00Z`) })
        .execute();
      rt[key] = id;
    };
    await salesReturn('a', dl.a!, 'confirmed', '2026-10-05');
    await salesReturn('b', dl.b!, 'draft', '2026-10-06');
    await db
      .insertInto('sales_credit_notes')
      .values({ id: (notes.ret = randomUUID()), credit_note_number: `LCN-${s}`, sales_return_id: rt.a!, customer_id: customer, currency: 'EGP', notes: null, custom_fields: '{}', branch_id: null, total_currency: 'EGP', grand_total: '300', created_at: new Date('2026-10-05T11:00:00Z') })
      .execute();
    notes.fin = randomUUID();
    await db
      .insertInto('financial_credit_notes')
      .values({ id: notes.fin, note_number: `LFCN-${s}`, customer_id: otherCustomer, branch_id: otherBranch, status: 'posted', note_date: '2026-10-07', reason: 'discount', sales_invoice_id: null, currency: 'EGP', total_amount: '150', reference: null, notes: null, created_by_user_id: null, created_at: new Date('2026-10-07T11:00:00Z') })
      .execute();

    // Receipts: 1,000 posted with 400 applied; 500 draft; 200 cancelled in the other branch.
    const payment = async (key: string, customerId: string, status: string, amount: string, date: string, branchId: string | null) => {
      const id = randomUUID();
      await db
        .insertInto('payments_received')
        .values({ id, payment_number: `LP-${key}-${s}`, customer_id: customerId, status, payment_date: date, payment_method: 'cash', reference_number: null, amount_amount: amount, amount_currency: 'EGP', notes: null, custom_fields: '{}', pos_session_id: null, treasury_id: null, branch_id: branchId, created_at: new Date(`${date}T12:00:00Z`) })
        .execute();
      pay[key] = id;
    };
    await payment('a', customer, 'posted', '1000', '2026-10-08', null);
    await payment('b', customer, 'draft', '500', '2026-10-09', null);
    await payment('c', otherCustomer, 'cancelled', '200', '2026-10-10', otherBranch);
    const invoiceId = randomUUID();
    await db
      .insertInto('sales_invoices')
      .values({ id: invoiceId, invoice_number: `LI3-${s}`, sales_order_id: so.a!, status: 'posted', invoice_date: '2026-10-02', due_date: null, notes: null, custom_fields: '{}', sales_channel_id: null, external_reference: null, branch_id: null, total_currency: 'EGP', grand_total: '400' })
      .execute();
    // Cheques: one in hand overdue (the rep's customer), one in hand due in 2 days (other branch), one collected.
    const cheque = async (key: string, customerId: string, chequeStatus: string, amount: string, due: string, branchId: string | null) => {
      const id = randomUUID();
      await db
        .insertInto('payments_received')
        .values({ id, payment_number: `LCH-${uniqueSuffix()}`, customer_id: customerId, status: 'posted', payment_date: '2026-10-01', payment_method: 'check', reference_number: null, amount_amount: amount, amount_currency: 'EGP', notes: null, custom_fields: '{}', pos_session_id: null, treasury_id: null, branch_id: branchId, cheque_number: `CN-${key}-${s}`, cheque_bank: 'NBE', cheque_due_date: due, cheque_status: chequeStatus })
        .execute();
      chq[key] = id;
    };
    await cheque('a', customer, 'in_hand', '100', shift(-3), null);
    await cheque('b', otherCustomer, 'in_hand', '60', shift(2), otherBranch);
    await cheque('c', customer, 'collected', '40', '2026-01-01', null);
    await db.insertInto('payment_allocations').values({ id: randomUUID(), payment_received_id: pay.a!, sales_invoice_id: invoiceId, allocated_amount_amount: '400', allocated_amount_currency: 'EGP' }).execute();
  });

  afterAll(async () => {
    await db.destroy();
  });

  describe('quotations', () => {
    const repo = new KyselyQuotationRepository();
    it('pages newest first with the whole count and per-status counts that ignore the status filter', async () => {
      const first = await repo.listPage(db, { partyId: customer }, all, page);
      expect(first.rows.map((r) => r.id)).toEqual([q.c, q.b]);
      expect(first.total).toBe(3);
      expect(first.rows[0]!.customerName).toBe(`عميل القوائم ${s}`);
      expect(first.statusCounts).toEqual({ all: 3, draft: 2, sent: 1 });
      const second = await repo.listPage(db, { partyId: customer }, all, { limit: 2, offset: 2 });
      expect(second.rows.map((r) => r.id)).toEqual([q.a]);
      expect(second.total).toBe(3);
      const drafts = await repo.listPage(db, { partyId: customer, status: 'draft' }, all, page);
      expect(drafts.total).toBe(2);
      expect(drafts.statusCounts.all).toBe(3);
    });

    it('filters by date, branch and search (number or customer name, LIKE wildcards literal)', async () => {
      const dated = await repo.listPage(db, { partyId: customer, fromDate: '2026-10-04', toDate: '2026-10-08' }, all, page);
      expect(dated.rows.map((r) => r.id)).toEqual([q.b]);
      const other = await repo.listPage(db, { partyId: customer, branchId: otherBranch }, { branchIds: null, mainBranchId: main }, page);
      expect(other.rows.map((r) => r.id)).toEqual([q.c]);
      const mainOnly = await repo.listPage(db, { partyId: customer, branchId: main }, { branchIds: null, mainBranchId: main }, page);
      expect(mainOnly.total).toBe(2); // no branch = the main branch
      const byNumber = await repo.listPage(db, { q: `LQ-b-${s}` }, all, page);
      expect(byNumber.rows.map((r) => r.id)).toEqual([q.b]);
      const byName = await repo.listPage(db, { q: `عميل تاني ${s}` }, all, page);
      expect(byName.rows.map((r) => r.id)).toEqual([q.d]);
      expect((await repo.listPage(db, { q: `LQ-%-${s}` }, all, page)).total).toBe(0);
      expect((await repo.listPage(db, { q: `LQ-_-${s}` }, all, page)).total).toBe(0); // _ is literal too
      expect((await repo.listPage(db, { q: `lq-b-${s}` }, all, page)).total).toBe(1); // case-insensitive
    });

    it('a branch-limited user sees their branch; a rep their customers only; a rep with no link nothing', async () => {
      const limited = await repo.listPage(db, { q: s }, { branchIds: [otherBranch], mainBranchId: main }, { limit: 50, offset: 0 });
      expect(limited.rows.map((r) => r.id)).toEqual([q.c]);
      const own = await repo.listPage(db, { q: s }, { ...all, salesRepId: rep }, { limit: 50, offset: 0 });
      expect(own.rows.map((r) => r.id).sort()).toEqual([q.a, q.b, q.c].sort());
      expect(own.statusCounts.all).toBe(3);
      expect((await repo.listPage(db, { q: s }, { ...all, salesRepId: null }, page)).total).toBe(0);
    });
  });

  describe('sales orders', () => {
    const repo = new KyselySalesOrderRepository();
    it('carries the customer and the non-cancelled invoiced amount', async () => {
      const result = await repo.listPage(db, { q: s }, all, { limit: 50, offset: 0 });
      expect(result.rows.map((r) => r.id)).toEqual([so.c, so.b, so.a]);
      const a = result.rows.find((r) => r.id === so.a)!;
      expect(a).toMatchObject({ customerName: `عميل القوائم ${s}`, invoicedMinorUnits: '1100' }) // 700 + 400 posted; the 900 cancelled one is left out;
      expect(result.rows.find((r) => r.id === so.b)!.invoicedMinorUnits).toBe('0');
      expect(result.statusCounts).toEqual({ all: 3, confirmed: 2, draft: 1 });
    });

    it('a rep owns orders on their rep or of their customers', async () => {
      const own = await repo.listPage(db, { q: s }, { ...all, salesRepId: rep }, { limit: 50, offset: 0 });
      expect(own.rows.map((r) => r.id).sort()).toEqual([so.a, so.b].sort());
    });
  });

  describe('deliveries', () => {
    const repo = new KyselyDeliveryRepository();
    it('pages with order, customer and warehouse; the branch is the warehouse’s', async () => {
      const result = await repo.listPage(db, { q: s }, all, { limit: 50, offset: 0 });
      expect(result.rows.map((r) => r.id)).toEqual([dl.c, dl.b, dl.a]);
      expect(result.rows[2]).toMatchObject({ salesOrderNumber: `LSO-a-${s}`, customerName: `عميل القوائم ${s}` });
      const limited = await repo.listPage(db, { q: s }, { branchIds: [otherBranch], mainBranchId: main }, { limit: 50, offset: 0 });
      expect(limited.rows.map((r) => r.id)).toEqual([dl.c]);
      const filtered = await repo.listPage(db, { q: s, branchId: main }, { branchIds: null, mainBranchId: main }, { limit: 50, offset: 0 });
      expect(filtered.rows.map((r) => r.id)).toEqual([dl.b, dl.a]);
      const dated = await repo.listPage(db, { q: s, fromDate: '2026-10-03', toDate: '2026-10-03' }, all, page);
      expect(dated.rows.map((r) => r.id)).toEqual([dl.b]);
      const own = await repo.listPage(db, { q: s }, { ...all, salesRepId: rep }, { limit: 50, offset: 0 });
      expect(own.rows.map((r) => r.id)).toEqual([dl.b, dl.a]);
      const byCustomer = await repo.listPage(db, { partyId: otherCustomer }, all, { limit: 50, offset: 0 });
      expect(byCustomer.rows.map((r) => r.id)).toEqual([dl.c, dl.b]);
    });
  });

  describe('sales returns', () => {
    const repo = new KyselySalesReturnRepository();
    it('pages with the credit note value and totals of the whole result', async () => {
      const result = await repo.listPage(db, { q: s }, all, page);
      expect(result.rows.map((r) => r.id)).toEqual([rt.b, rt.a]);
      expect(result.rows[1]).toMatchObject({ deliveryNumber: `LD-a-${s}`, customerName: `عميل القوائم ${s}`, currency: 'EGP', totalMinorUnits: '300' });
      expect(result.rows[0]!.totalMinorUnits).toBeNull();
      expect(result.total).toBe(2);
      expect(result.totals).toEqual([{ currency: 'EGP', count: 1, totalMinorUnits: '300', outstandingMinorUnits: '0' }]);
      expect(result.statusCounts).toEqual({ all: 2, confirmed: 1, draft: 1 });
      const own = await repo.listPage(db, { q: s }, { ...all, salesRepId: randomUUID() }, page);
      expect(own.total).toBe(0);
    });
  });

  describe('receipts', () => {
    const register = new SalesRegisterService(new CustomerLedgerSource());
    it('pages with allocated / unallocated, an "unallocated" tab and totals of the whole result', async () => {
      const result = await register.paymentPage(db, { q: `LP-`, partyId: customer }, all, { limit: 1, offset: 0 });
      expect(result.items.map((r) => r.id)).toEqual([pay.b]);
      expect(result.total).toBe(2);
      expect(result.statusCounts).toEqual({ all: 2, posted: 1, draft: 1, unallocated: 1 });
      expect(result.totals).toEqual([{ currency: 'EGP', count: 2, totalMinorUnits: '1500', outstandingMinorUnits: '600' }]);
      const open = await register.paymentPage(db, { q: 'LP-', partyId: customer, status: 'unallocated' }, all, page);
      expect(open.items).toHaveLength(1);
      expect(open.items[0]).toMatchObject({ id: pay.a, allocatedMinorUnits: '400', unallocatedMinorUnits: '600' });
      expect(open.statusCounts.all).toBe(2);
    });

    it('applies branch and own-records limits', async () => {
      const limited = await register.paymentPage(db, { q: 'LP-' }, { branchIds: [otherBranch], mainBranchId: main }, { limit: 50, offset: 0 });
      expect(limited.items.map((r) => r.id)).toEqual([pay.c]);
      const own = await register.paymentPage(db, { q: 'LP-' }, { ...all, salesRepId: rep }, { limit: 50, offset: 0 });
      expect(own.items.map((r) => r.id).sort()).toEqual([pay.a, pay.b].sort());
    });
  });

  describe('credit notes (both kinds)', () => {
    const register = new SalesRegisterService(new CustomerLedgerSource());
    it('merges return and financial notes, counts by kind, totals the whole result', async () => {
      const result = await register.creditNotePage(db, { q: s }, all, { limit: 50, offset: 0 });
      expect(result.items.map((r) => r.id)).toEqual([notes.fin, notes.ret]);
      expect(result.items[0]).toMatchObject({ kind: 'financial', source: 'discount', status: 'posted', totalMinorUnits: '150', date: '2026-10-07' });
      expect(result.items[1]).toMatchObject({ kind: 'return', source: `LRT-a-${s}`, status: null, totalMinorUnits: '300' });
      expect(result.statusCounts).toEqual({ all: 2, return: 1, financial: 1 });
      expect(result.totals).toEqual([{ currency: 'EGP', count: 2, totalMinorUnits: '450', outstandingMinorUnits: '0' }]);
      const financial = await register.creditNotePage(db, { q: s, status: 'financial' }, all, page);
      expect(financial.items.map((r) => r.id)).toEqual([notes.fin]);
      const own = await register.creditNotePage(db, { q: s }, { ...all, salesRepId: rep }, page);
      expect(own.items.map((r) => r.id)).toEqual([notes.ret]);
      const limited = await register.creditNotePage(db, { q: s }, { branchIds: [main], mainBranchId: main }, page);
      expect(limited.items.map((r) => r.id)).toEqual([notes.ret]);
    });
  });

  describe('received cheques', () => {
    const service = new ReceivedChequesService({} as OutboxWriterService);
    it('pages soonest due first, counts by cheque status, filters by due date and scopes like receipts', async () => {
      const result = await service.page(db, { q: `-${s}` }, all, { limit: 50, offset: 0 });
      expect(result.items.map((r) => r.id)).toEqual([chq.c, chq.a, chq.b]);
      expect(result.statusCounts).toEqual({ all: 3, in_hand: 2, collected: 1 });
      expect(result.items[1]).toMatchObject({ chequeNumber: `CN-a-${s}`, customerName: `عميل القوائم ${s}`, dueDate: shift(-3), status: 'in_hand' });
      expect(result.totals).toEqual([{ currency: 'EGP', count: 3, totalMinorUnits: '200', outstandingMinorUnits: '0' }]);
      const due = await service.page(db, { q: `-${s}`, fromDate: shift(0), toDate: shift(7) }, all, page);
      expect(due.items.map((r) => r.id)).toEqual([chq.b]);
      const own = await service.page(db, { q: `-${s}` }, { ...all, salesRepId: rep }, { limit: 50, offset: 0 });
      expect(own.items.map((r) => r.id)).toEqual([chq.c, chq.a]);
      const limited = await service.page(db, { q: `-${s}` }, { branchIds: [otherBranch], mainBranchId: main }, page);
      expect(limited.items.map((r) => r.id)).toEqual([chq.b]);
    });

    it('summarises what is in hand, due this week and overdue, within the user’s scope', async () => {
      expect(await service.summary(db, { ...all, salesRepId: rep })).toEqual([
        { currency: 'EGP', openCount: 1, openMinorUnits: '100', dueSoonMinorUnits: '0', overdueMinorUnits: '100' },
      ]);
      expect(await service.summary(db, { branchIds: [otherBranch], mainBranchId: main })).toEqual([
        { currency: 'EGP', openCount: 1, openMinorUnits: '60', dueSoonMinorUnits: '60', overdueMinorUnits: '0' },
      ]);
    });
  });

  describe('customers', () => {
    const repo = new KyselyCustomerRepository();
    it('pages by name with active / inactive counts, search, and a rep’s own customers', async () => {
      const result = await repo.listPage(db, { q: s }, all, { limit: 50, offset: 0 });
      expect(result.rows.map((r) => r.id)).toEqual([customer, otherCustomer]); // by name: «عميل القوائم» before «عميل تاني»
      expect(result.statusCounts).toEqual({ all: 2, active: 2 });
      expect(result.rows[0]!.salesRepName).toBe('Rep');
      const own = await repo.listPage(db, { q: s }, { ...all, salesRepId: rep }, page);
      expect(own.rows.map((r) => r.id)).toEqual([customer]);
      expect((await repo.listPage(db, { q: s, status: 'inactive' }, all, page)).total).toBe(0);
    });

    it('computes balances for the page’s customers only', async () => {
      const register = new SalesRegisterService(new CustomerLedgerSource());
      const balances = await register.customerBalances(db, [{ id: customer, defaultCurrency: 'EGP' }]);
      // Invoices 700 + 400 (the cancelled 900 left out) − credit note 300 − receipt 1,000 − cheques 100 + 40.
      expect(balances).toEqual(new Map([[customer, -340n]]));
    });
  });
});
