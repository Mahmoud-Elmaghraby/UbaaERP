import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { Kysely } from 'kysely';
import { createE2eApp } from './app';
import { authHeader, loginAs, type LoggedInSession } from './auth-helpers';
import { E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD } from './global-setup';
import { createTenantKyselyClient, type TenantDatabase } from '../../src/database/tenant/kysely-client';
import { mustGetTestDatabaseUrl } from '../support/test-tenant';
import { serializeModuleToggles } from './module-toggle-lock';

/**
 * Reps' commissions (migration 0157): a tiered plan on invoiced sales net of returns and a fixed plan on collections;
 * the monthly sheet computed from the books, adjusted by hand, approved (one entry: commission expense / payable),
 * the outside rep paid from a treasury (and that payment voided), the employee rep's commission taken by payroll
 * (Dr commissions payable), the sheet refusing a void while payroll holds it, and voided once the run is reversed.
 */
describe('Sales commissions (e2e)', () => {
  let app: INestApplication;
  let owner: LoggedInSession;
  let db: Kysely<TenantDatabase>;
  const schema = () => process.env.TEST_E2E_TENANT_SCHEMA as string;
  const egp = (minor: string) => ({ amountMinorUnits: minor, currency: 'EGP' });
  const toggleKeys = ['sales.reps', 'hr', 'sales.sales_orders', 'sales.deliveries', 'purchases.purchase_orders', 'purchases.goods_receipts'];
  const status = (code: number) => (r: request.Response) => {
    if (r.status !== code) throw new Error(`expected ${code}, got ${r.status}: ${JSON.stringify(r.body)}`);
  };

  beforeAll(async () => {
    app = await createE2eApp();
    owner = await loginAs(app, schema(), E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD);
    db = createTenantKyselyClient(mustGetTestDatabaseUrl(), schema());
    await request(app.getHttpServer()).get('/accounting-settings').set(...authHeader(owner)).expect(200);
  });

  afterAll(async () => {
    await db.destroy();
    await app.close();
  });

  serializeModuleToggles(() => db, toggleKeys);
  beforeEach(async () => {
    for (const [key, enabled] of [
      ['sales.reps', true],
      ['hr', true],
      ['sales.sales_orders', false],
      ['sales.deliveries', false],
      ['purchases.purchase_orders', false],
      ['purchases.goods_receipts', false],
    ] as const) {
      await db
        .insertInto('tenant_feature_toggles')
        .values({ feature_key: key, enabled })
        .onConflict((oc) => oc.column('feature_key').doUpdateSet({ enabled }))
        .execute();
    }
    owner = await loginAs(app, schema(), E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD);
  });

  async function waitForProcessed(eventType: string, entityId: string): Promise<void> {
    for (let i = 0; i < 40; i += 1) {
      const rows = await db.selectFrom('outbox_events').select(['status', 'payload']).where('event_type', '=', eventType).execute();
      const mine = rows.filter((r) => (r.payload as { entityId?: string }).entityId === entityId);
      if (mine.length > 0 && mine.every((r) => r.status === 'processed')) return;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error(`${eventType} for ${entityId} was not processed`);
  }

  /** The entry's lines as { code: [debit, credit] }. */
  async function entryLines(sourceType: string, sourceId: string): Promise<Record<string, [string, string]>> {
    const rows = await db
      .selectFrom('journal_entries as e')
      .innerJoin('journal_entry_lines as l', 'l.journal_entry_id', 'e.id')
      .innerJoin('chart_of_accounts as a', 'a.id', 'l.account_id')
      .select(['a.code', 'l.debit_amount as debit', 'l.credit_amount as credit'])
      .where('e.source_reference_type', '=', sourceType)
      .where('e.source_reference_id', '=', sourceId)
      .execute();
    const out: Record<string, [string, string]> = {};
    for (const r of rows) {
      const [d, c] = out[r.code] ?? ['0', '0'];
      out[r.code] = [(BigInt(d) + BigInt(String(r.debit))).toString(), (BigInt(c) + BigInt(String(r.credit))).toString()];
    }
    return out;
  }

  it('computes, approves, pays and settles a month of commissions, through a treasury and through payroll', async () => {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const s = Date.now().toString().slice(-7);
    // A past month of its own (one live sheet per month per tenant): 2020-01 … 2025-12.
    const index = Number(s) % 72;
    const month = `${2020 + Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
    const day = (d: number) => `${month}-${String(d).padStart(2, '0')}`;
    const lastDay = `${month}-${String(new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate()).padStart(2, '0')}`;
    // Earlier runs that drew the same month: clear them (test tenant only).
    const stale = await db.selectFrom('commission_sheets').select('id').where('month', '=', `${month}-01`).execute();
    if (stale.length) {
      const ids = stale.map((x) => x.id);
      await db.deleteFrom('hr_pay_adjustments').where('commission_sheet_line_id', 'in', db.selectFrom('commission_sheet_lines').select('id').where('sheet_id', 'in', ids)).execute();
      await db.updateTable('commission_sheet_lines').set({ payment_id: null }).where('sheet_id', 'in', ids).execute();
      await db.deleteFrom('commission_payments').where('sheet_id', 'in', ids).execute();
      await db.deleteFrom('commission_sheets').where('id', 'in', ids).execute();
    }
    // The month's fiscal year: postings only auto-create the first year or roll forward, so a past year
    // is missing once another suite has posted today (ACCOUNTING_PERIOD.NO_PERIOD_FOR_DATE).
    const year = month.slice(0, 4);
    const covered = await db.selectFrom('fiscal_years').select('id').where('start_date', '<=', `${month}-01`).where('end_date', '>=', lastDay).executeTakeFirst();
    if (!covered) {
      await request(server)
        .post('/fiscal-years')
        .set(...auth)
        .send({ name: `السنة المالية ${year}`, startDate: `${year}-01-01`, endDate: `${year}-12-31` })
        .expect(status(201));
    }

    // Plans: tiered on invoiced (0 → 0%, 80% → 1.5%, 100% → 2.5%) and 2% fixed on collections.
    const badTiers = await request(server)
      .post('/commission-plans')
      .set(...auth)
      .send({ name: `شرائح خطأ ${s}`, basis: 'invoiced', kind: 'tiered', tiers: [{ fromPercent: 0, rate: 2 }, { fromPercent: 100, rate: 1 }] })
      .expect(422);
    expect(badTiers.body.code).toBe('COMMISSION_PLAN.TIERS_NOT_RISING');
    const tiered = (
      await request(server)
        .post('/commission-plans')
        .set(...auth)
        .send({ name: `شرائح ${s}`, basis: 'invoiced', kind: 'tiered', tiers: [{ fromPercent: 100, rate: 2.5 }, { fromPercent: 0, rate: 0 }, { fromPercent: 80, rate: 1.5 }] })
        .expect(status(201))
    ).body;
    expect(tiered.tiers.map((x: { fromPercent: number }) => x.fromPercent)).toEqual([0, 80, 100]);
    const fixed = (await request(server).post('/commission-plans').set(...auth).send({ name: `ثابت ${s}`, basis: 'collected', kind: 'fixed', rate: 2 }).expect(status(201))).body;

    // Rep A: outside agent on the tiered plan. Rep B: an employee (own department) on the fixed plan.
    const department = (await request(server).post('/hr/departments').set(...auth).send({ name: `مبيعات ${s}` }).expect(status(201))).body.id as string;
    const employee = (
      await request(server)
        .post('/hr/employees')
        .set(...auth)
        .send({ fullName: `مندوب موظف ${s}`, hireDate: '2019-01-01', departmentId: department, attendanceTracked: false })
        .expect(status(201))
    ).body.id as string;
    await request(server).post(`/hr/employees/${employee}/salaries`).set(...auth).send({ effectiveFrom: '2019-01-01', basicMinorUnits: '500000' }).expect(status(201));
    const repA = (await request(server).post('/sales-reps').set(...auth).send({ code: `CA-${s}`, name: `مندوب خارجي ${s}`, commissionPlanId: tiered.id }).expect(status(201))).body.id as string;
    const repB = (
      await request(server).post('/sales-reps').set(...auth).send({ code: `CB-${s}`, name: `مندوب موظف ${s}`, employeeId: employee, commissionPlanId: fixed.id }).expect(status(201))
    ).body.id as string;
    await request(server).delete(`/commission-plans/${tiered.id}`).set(...auth).expect(422);

    // A target of 10,000.00 for rep A.
    const targets = (
      await request(server)
        .put('/commission-targets')
        .set(...auth)
        .send({ month, targets: [{ salesRepId: repA, targetMinorUnits: '1000000' }] })
        .expect(status(200))
    ).body as { rows: { salesRepId: string; targetMinorUnits: string | null }[] };
    expect(targets.rows.find((r) => r.salesRepId === repA)?.targetMinorUnits).toBe('1000000');

    // Stock, then the month's documents.
    const supplier = (await request(server).post('/suppliers').set(...auth).send({ name: `مورد عمولات ${s}`, defaultCurrency: 'EGP' }).expect(201)).body.id as string;
    const customer = (await request(server).post('/customers').set(...auth).send({ name: `عميل عمولات ${s}`, defaultCurrency: 'EGP' }).expect(201)).body.id as string;
    const product = (await request(server).post('/products').set(...auth).send({ code: `CM-${s}`, name: `حلاوة ${s}` }).expect(201)).body;
    const variantId = product.variants[0].id as string;
    const warehouseId = (await request(server).post('/warehouses').set(...auth).send({ code: `CMW-${s}`, name: `مخزن عمولات ${s}` }).expect(201)).body.id as string;
    const purchase = await request(server)
      .post('/purchase-invoices')
      .set(...auth)
      .send({ supplierId: supplier, warehouseId, invoiceDate: day(1), directLines: [{ productVariantId: variantId, quantityInvoiced: 20, unitPrice: egp('1000'), taxRuleIds: [] }] })
      .expect(status(201));
    await request(server).post(`/purchase-invoices/${purchase.body.id}/post`).set(...auth).expect(status(201));
    const receipt = await db.selectFrom('goods_receipts').select('id').where('source_purchase_invoice_id', '=', purchase.body.id).executeTakeFirstOrThrow();
    await waitForProcessed('purchases.goods_receipt.confirmed', receipt.id);

    const sell = async (salesRepId: string, quantity: number) => {
      const sale = await request(server)
        .post('/sales-invoices')
        .set(...auth)
        .send({ customerId: customer, warehouseId, invoiceDate: day(10), salesRepId, directLines: [{ productVariantId: variantId, quantity, unitPrice: egp('200000'), taxRuleIds: [] }] })
        .expect(status(201));
      await request(server).post(`/sales-invoices/${sale.body.id}/post`).set(...auth).expect(status(201));
      return sale.body.id as string;
    };
    // Rep A: 6 × 2,000.00 = 12,000.00, then 1 returned in the month → 10,000.00 = 100% of target → 2.5%.
    const invoiceA = await sell(repA, 6);
    const delivery = await db
      .selectFrom('deliveries as d')
      .innerJoin('delivery_lines as l', 'l.delivery_id', 'd.id')
      .select(['d.id as delivery_id', 'l.id as line_id'])
      .where('d.source_sales_invoice_id', '=', invoiceA)
      .executeTakeFirstOrThrow();
    await waitForProcessed('sales.delivery.confirmed', delivery.delivery_id);
    const back = await request(server)
      .post('/sales-returns')
      .set(...auth)
      .send({ deliveryId: delivery.delivery_id, returnDate: day(20), lines: [{ deliveryLineId: delivery.line_id, quantityReturned: 1, condition: 'sellable' }] })
      .expect(status(201));
    await request(server).post(`/sales-returns/${back.body.id}/confirm`).set(...auth).expect(status(201));
    // Rep B: an invoice of 10,000.00, of which 6,000.00 collected in the month → 2% of 6,000.00.
    const invoiceB = await sell(repB, 5);
    const cash = (
      await request(server)
        .post('/treasuries')
        .set(...auth)
        .send({ code: `CMT-${s}`, name: `خزينة عمولات ${s}`, kind: 'cash', currency: 'EGP', openingBalanceMinorUnits: '5000000', openingBalanceDate: '2019-01-01' })
        .expect(status(201))
    ).body.id as string;
    const paid = await request(server)
      .post('/payments-received')
      .set(...auth)
      .send({ customerId: customer, amount: egp('600000'), paymentMethod: 'cash', paymentDate: day(25), treasuryId: cash, allocations: [{ salesInvoiceId: invoiceB, allocatedAmount: egp('600000') }] })
      .expect(status(201));
    await request(server).post(`/payments-received/${paid.body.id}/post`).set(...auth).expect(status(201));

    // The sheet.
    const created = await request(server).post('/commission-sheets').set(...auth).send({ month }).expect(status(201));
    const sheetId = created.body.id as string;
    const lineOf = (body: { lines: { salesRepId: string }[] }, rep: string) => body.lines.find((l) => l.salesRepId === rep) as Record<string, unknown> & { id: string };
    expect(lineOf(created.body, repA)).toMatchObject({ baseMinorUnits: '1000000', documentCount: 2, achievementPercent: 100, rate: 2.5, computedMinorUnits: '25000', commissionMinorUnits: '25000' });
    expect(lineOf(created.body, repB)).toMatchObject({ baseMinorUnits: '600000', documentCount: 1, rate: 2, commissionMinorUnits: '12000', warnings: [] });
    const duplicate = await request(server).post('/commission-sheets').set(...auth).send({ month }).expect(422);
    expect(duplicate.body.code).toBe('COMMISSION_SHEET.MONTH_TAKEN');
    const documents = (await request(server).get(`/commission-sheets/${sheetId}/lines/${lineOf(created.body, repA).id}/documents`).set(...auth).expect(200)).body as { kind: string; baseMinorUnits: string }[];
    expect(documents.map((d) => [d.kind, d.baseMinorUnits])).toEqual([
      ['invoice', '1200000'],
      ['credit_note', '-200000'],
    ]);

    // A hand adjustment needs a reason and stays across a recalculation.
    const lineA = lineOf(created.body, repA).id;
    await request(server).patch(`/commission-sheets/${sheetId}/lines/${lineA}`).set(...auth).send({ adjustmentMinorUnits: '5000' }).expect(400);
    await request(server).patch(`/commission-sheets/${sheetId}/lines/${lineA}`).set(...auth).send({ adjustmentMinorUnits: '5000', adjustmentNote: 'حافز عميل جديد' }).expect(status(200));
    const recalculated = await request(server).post(`/commission-sheets/${sheetId}/recalculate`).set(...auth).expect(status(201));
    expect(lineOf(recalculated.body, repA)).toMatchObject({ adjustmentMinorUnits: '5000', commissionMinorUnits: '30000' });

    // Approve: rep A from a treasury, rep B through payroll; one entry Dr 5295 / Cr 2111 for 420.00.
    const approved = await request(server).post(`/commission-sheets/${sheetId}/approve`).set(...auth).expect(status(201));
    expect(approved.body.status).toBe('approved');
    expect(lineOf(approved.body, repA).settlement).toBe('treasury');
    expect(lineOf(approved.body, repB).settlement).toBe('payroll');
    await waitForProcessed('sales.commission_sheet.approved', sheetId);
    expect(await entryLines('commission_sheet', sheetId)).toEqual({ '5295': ['42000', '0'], '2111': ['0', '42000'] });
    await request(server).put('/commission-targets').set(...auth).send({ month, targets: [{ salesRepId: repA, targetMinorUnits: '1' }] }).expect(422);

    // Rep B's commission is a pay adjustment of the month, read-only in HR.
    await waitForProcessed('sales.commission_sheet.to_payroll', sheetId);
    const adjustment = await db
      .selectFrom('hr_pay_adjustments')
      .select(['id', 'kind', 'amount_minor', 'pay_month'])
      .where('commission_sheet_line_id', '=', lineOf(approved.body, repB).id)
      .executeTakeFirstOrThrow();
    expect(adjustment).toMatchObject({ kind: 'commission', amount_minor: '12000', pay_month: `${month}-01` });
    const locked = await request(server).delete(`/hr/pay-adjustments/${adjustment.id}`).set(...auth).expect(422);
    expect(locked.body.code).toBe('HR_PAY_ADJUSTMENT.FROM_COMMISSION');

    // Pay rep A from the treasury, then void that payment: money out and back, Dr 2111 / Cr treasury mirrored.
    const afterPay = await request(server).post(`/commission-sheets/${sheetId}/pay`).set(...auth).send({ treasuryId: cash, date: lastDay }).expect(status(201));
    const payment = afterPay.body.payments[0] as { id: string; amountMinorUnits: string };
    expect(payment.amountMinorUnits).toBe('30000');
    expect(lineOf(afterPay.body, repA).settled).toBe(true);
    await waitForProcessed('sales.commission.paid', payment.id);
    const payEntry = await entryLines('commission_payment', payment.id);
    expect(payEntry['2111']).toEqual(['30000', '0']);
    const blocked = await request(server).post(`/commission-sheets/${sheetId}/void`).set(...auth).send({ reason: 'خطأ في الحساب', date: lastDay }).expect(422);
    expect(blocked.body.code).toBe('COMMISSION_SHEET.HAS_PAYMENTS');
    await request(server).post(`/commission-sheets/${sheetId}/payments/${payment.id}/void`).set(...auth).send({ reason: 'اتصرف بالغلط', date: lastDay }).expect(status(201));
    await waitForProcessed('sales.commission.payment_voided', payment.id);
    const statement = (await request(server).get(`/treasuries/${cash}/statement`).set(...auth).expect(200)).body as { rows: { kind: string }[] };
    expect(statement.rows.map((r) => r.kind)).toEqual(expect.arrayContaining(['commission_payment', 'commission_payment_void']));

    // Payroll of rep B's department for the month takes the commission: gross includes it, the entry clears 2111.
    const run = await request(server).post('/hr/payroll-runs').set(...auth).send({ month, departmentId: department }).expect(status(201));
    expect(run.body.lines).toHaveLength(1);
    expect(run.body.lines[0]).toMatchObject({ commissionMinorUnits: '12000', grossMinorUnits: '512000' });
    await request(server).post(`/hr/payroll-runs/${run.body.id}/post`).set(...auth).expect(status(201));
    await waitForProcessed('hr.payroll.posted', run.body.id);
    const payrollEntry = await entryLines('hr_payroll', run.body.id);
    expect(payrollEntry['2111']).toEqual(['12000', '0']);
    expect(payrollEntry['521']).toEqual(['500000', '0']);
    const sheetNow = (await request(server).get(`/commission-sheets/${sheetId}`).set(...auth).expect(200)).body;
    expect(lineOf(sheetNow, repB)).toMatchObject({ settled: true, settledBy: run.body.number });

    // The sheet can't be voided while payroll holds a commission; once the run is reversed it can.
    const inPayroll = await request(server).post(`/commission-sheets/${sheetId}/void`).set(...auth).send({ reason: 'خطأ في الحساب', date: lastDay }).expect(422);
    expect(inPayroll.body.code).toBe('COMMISSION_SHEET.IN_PAYROLL');
    await request(server).post(`/hr/payroll-runs/${run.body.id}/reverse`).set(...auth).send({ reason: 'تصحيح', date: lastDay }).expect(status(201));
    await request(server).post(`/commission-sheets/${sheetId}/void`).set(...auth).send({ reason: 'خطأ في الحساب', date: lastDay }).expect(status(201));
    await waitForProcessed('sales.commission_sheet.voided', sheetId);
    await waitForProcessed('sales.commission_sheet.payroll_withdrawn', sheetId);
    const mirrored = await db
      .selectFrom('journal_entries')
      .select('source_reference_type')
      .where('source_reference_id', '=', sheetId)
      .execute();
    expect(mirrored).toHaveLength(2);
    const left = await db.selectFrom('hr_pay_adjustments').select('id').where('commission_sheet_line_id', '=', lineOf(approved.body, repB).id).execute();
    expect(left).toHaveLength(0);
    // The month is free for a new sheet.
    await request(server).post('/commission-sheets').set(...auth).send({ month }).expect(status(201));
  }, 120_000);
});
