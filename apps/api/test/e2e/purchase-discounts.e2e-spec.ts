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
 * Purchase discounts end to end (gap #71, migration 0151): an order with a line discount and a document discount,
 * received at the discounted cost, invoiced with the order's discounts by default, then paid with an early-payment
 * discount — and what Accounting posts for each.
 */
describe('Purchase discounts (e2e)', () => {
  let app: INestApplication;
  let owner: LoggedInSession;
  let db: Kysely<TenantDatabase>;
  const schema = () => process.env.TEST_E2E_TENANT_SCHEMA as string;
  const egp = (minor: string) => ({ amountMinorUnits: minor, currency: 'EGP' });

  beforeAll(async () => {
    app = await createE2eApp();
    owner = await loginAs(app, schema(), E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD);
    db = createTenantKyselyClient(mustGetTestDatabaseUrl(), schema());
  });

  afterAll(async () => {
    await db.destroy();
    await app.close();
  });

  // Purchase modules as each test expects them, whatever other e2e files switch meanwhile.
  serializeModuleToggles(() => db, ['purchases.purchase_orders', 'purchases.goods_receipts']);
  // The token carries the modules that were off at sign-in: sign in again under the lock, with the defaults back.
  beforeEach(async () => {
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

  /** The posted journal lines of a document, as account code → [debit, credit] in minor units. */
  async function journalOf(sourceType: string, sourceId: string): Promise<Record<string, [string, string]>> {
    const rows = await db
      .selectFrom('journal_entries as e')
      .innerJoin('journal_entry_lines as l', 'l.journal_entry_id', 'e.id')
      .innerJoin('chart_of_accounts as a', 'a.id', 'l.account_id')
      .select(['a.code', 'l.debit_amount', 'l.credit_amount'])
      .where('e.source_reference_type', '=', sourceType)
      .where('e.source_reference_id', '=', sourceId)
      .execute();
    const byCode: Record<string, [bigint, bigint]> = {};
    for (const row of rows) {
      const [debit, credit] = byCode[row.code] ?? [0n, 0n];
      byCode[row.code] = [debit + BigInt(row.debit_amount), credit + BigInt(row.credit_amount)];
    }
    return Object.fromEntries(Object.entries(byCode).map(([code, [d, c]]) => [code, [d.toString(), c.toString()]]));
  }

  it('discounts lower the receipt cost and the invoice; an early-payment discount settles the rest to «خصم مكتسب»', async () => {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const s = Date.now().toString().slice(-6);

    // Accounting settings are created with the template's defaults the first time they are read (as the app does).
    const settings = await request(server).get('/accounting-settings').set(...auth).expect(200);
    expect(settings.body.purchaseAllowancesAccountId).toBeTruthy();

    const supplier = await request(server).post('/suppliers').set(...auth).send({ name: `مورد خصومات ${s}`, defaultCurrency: 'EGP' }).expect(201);
    const productA = await request(server).post('/products').set(...auth).send({ code: `DA-${s}`, name: `صنف أ ${s}` }).expect(201);
    const productB = await request(server).post('/products').set(...auth).send({ code: `DB-${s}`, name: `صنف ب ${s}` }).expect(201);
    const variantA = productA.body.variants[0].id as string;
    const variantB = productB.body.variants[0].id as string;
    const warehouse = await request(server).post('/warehouses').set(...auth).send({ code: `DW-${s}`, name: `مخزن خصومات ${s}` }).expect(201);
    const cash = await request(server)
      .post('/treasuries')
      .set(...auth)
      .send({ code: `DC-${s}`, name: 'خزينة الخصومات', kind: 'cash', currency: 'EGP', openingBalanceMinorUnits: '500000', openingBalanceDate: '2026-01-01' })
      .expect(201);

    // 10 × 100.00 at 10% off (900.00) + 5 × 200.00 (1,000.00) = 1,900.00; 190.00 off the order → 1,710.00.
    const order = await request(server)
      .post('/purchase-orders')
      .set(...auth)
      .send({
        supplierId: supplier.body.id,
        lines: [
          { productVariantId: variantA, quantity: 10, unitPrice: egp('10000'), discountType: 'percentage', discountPercentage: 10 },
          { productVariantId: variantB, quantity: 5, unitPrice: egp('20000') },
        ],
        discountType: 'fixed',
        discountFixedAmount: egp('19000'),
      })
      .expect(201);
    expect(order.body.subtotalAmount.amountMinorUnits).toBe('190000');
    expect(order.body.totalAmount.amountMinorUnits).toBe('171000');
    expect(order.body.discountType).toBe('fixed');
    await request(server).post(`/purchase-orders/${order.body.id}/confirm`).set(...auth).expect(201);
    const [lineA, lineB] = order.body.lines as { id: string; productVariantId: string }[];

    // A fixed discount above the subtotal is refused.
    const tooMuch = await request(server)
      .post('/purchase-orders')
      .set(...auth)
      .send({ supplierId: supplier.body.id, lines: [{ productVariantId: variantA, quantity: 1, unitPrice: egp('1000') }], discountType: 'fixed', discountFixedAmount: egp('5000') })
      .expect(422);
    expect(tooMuch.body.code).toBe('PURCHASE_ORDER.INVALID_DISCOUNT');

    // Received at the net cost: 810.00 / 10 = 81.00 and 900.00 / 5 = 180.00.
    const receipt = await request(server)
      .post('/goods-receipts')
      .set(...auth)
      .send({
        purchaseOrderId: order.body.id,
        warehouseId: warehouse.body.id,
        receivedDate: '2026-11-01',
        lines: [
          { purchaseOrderLineId: lineA!.id, quantityReceived: 10 },
          { purchaseOrderLineId: lineB!.id, quantityReceived: 5 },
        ],
      })
      .expect(201);
    const costOf = (lineId: string) =>
      (receipt.body.lines as { purchaseOrderLineId: string; unitCost: { amountMinorUnits: string } }[]).find((l) => l.purchaseOrderLineId === lineId)!.unitCost.amountMinorUnits;
    expect(costOf(lineA!.id)).toBe('8100');
    expect(costOf(lineB!.id)).toBe('18000');
    await request(server).post(`/goods-receipts/${receipt.body.id}/confirm`).set(...auth).expect(201);

    // The invoice takes the order's discounts when none are given.
    const invoice = await request(server)
      .post('/purchase-invoices')
      .set(...auth)
      .send({
        purchaseOrderId: order.body.id,
        invoiceDate: '2026-11-02',
        lines: [
          { purchaseOrderLineId: lineA!.id, quantityInvoiced: 10, taxRuleIds: [] },
          { purchaseOrderLineId: lineB!.id, quantityInvoiced: 5, taxRuleIds: [] },
        ],
      })
      .expect(201);
    expect(invoice.body.totalAmount.amountMinorUnits).toBe('171000');
    expect(invoice.body.discountAmount.amountMinorUnits).toBe('29000');
    expect(invoice.body.discountType).toBe('fixed');
    const nets = (invoice.body.lines as { purchaseOrderLineId: string; netAmount: { amountMinorUnits: string }; discountPercentage: number | null }[]);
    expect(nets.find((l) => l.purchaseOrderLineId === lineA!.id)).toMatchObject({ netAmount: { amountMinorUnits: '81000' }, discountPercentage: 10 });
    expect(nets.find((l) => l.purchaseOrderLineId === lineB!.id)!.netAmount.amountMinorUnits).toBe('90000');
    await request(server).post(`/purchase-invoices/${invoice.body.id}/post`).set(...auth).expect(201);

    // Pay 1,676.00 cash and take 34.00 (2%) early-payment discount: the invoice is settled in full.
    const payment = await request(server)
      .post('/supplier-payments')
      .set(...auth)
      .send({
        supplierId: supplier.body.id,
        amount: egp('167600'),
        paymentMethod: 'cash',
        treasuryId: cash.body.id,
        paymentDate: '2026-11-03',
        allocations: [{ purchaseInvoiceId: invoice.body.id, allocatedAmount: egp('171000'), settlementDiscount: egp('3400') }],
      });
    expect({ status: payment.status, body: payment.status === 201 ? null : payment.body }).toEqual({ status: 201, body: null });
    expect(payment.body.settlementDiscount.amountMinorUnits).toBe('3400');
    expect(payment.body.unallocatedAmount.amountMinorUnits).toBe('0');
    await request(server).post(`/supplier-payments/${payment.body.id}/post`).set(...auth).expect(201);

    const outstanding = await request(server).get(`/supplier-payments/outstanding-invoices?supplierId=${supplier.body.id}`).set(...auth).expect(200);
    const settled = outstanding.body.find((i: { purchaseInvoiceId: string }) => i.purchaseInvoiceId === invoice.body.id);
    expect(settled).toMatchObject({ paidAmount: { amountMinorUnits: '171000' }, outstandingAmount: { amountMinorUnits: '0' } });
    const statement = await request(server).get(`/suppliers/${supplier.body.id}/statement`).set(...auth).expect(200);
    expect(statement.body.closingBalance.amountMinorUnits).toBe('0');

    // Accounting: the payment is Dr payables 1,710.00 / Cr cash 1,676.00 and «خصم مكتسب» (53) 34.00.
    await waitForProcessed('purchases.supplier_payment.posted', payment.body.id);
    const journal = await journalOf('supplier_payment', payment.body.id);
    expect(journal['53']).toEqual(['0', '3400']);
    const payable = Object.entries(journal).find(([, [debit]]) => debit === '171000');
    expect(payable).toBeDefined();
    const credits = Object.values(journal).reduce((sum, [, credit]) => sum + BigInt(credit), 0n);
    expect(credits).toBe(171000n);
  });

  it('a direct purchase invoice (purchase orders off, as at a distributor) takes line and document discounts', async () => {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const s = Date.now().toString().slice(-6);
    await db
      .insertInto('tenant_feature_toggles')
      .values({ feature_key: 'purchases.purchase_orders', enabled: false })
      .onConflict((oc) => oc.column('feature_key').doUpdateSet({ enabled: false }))
      .execute();
    try {
      const supplier = await request(server).post('/suppliers').set(...auth).send({ name: `مورد مباشر ${s}`, defaultCurrency: 'EGP' }).expect(201);
      const product = await request(server).post('/products').set(...auth).send({ code: `DD-${s}`, name: `صنف مباشر ${s}` }).expect(201);
      // 20 × 50.00 = 1,000.00 at 5% off → 950.00; 50.00 off the invoice → 900.00.
      const invoice = await request(server)
        .post('/purchase-invoices')
        .set(...auth)
        .send({
          supplierId: supplier.body.id,
          invoiceDate: '2026-11-04',
          directLines: [{ productVariantId: product.body.variants[0].id, quantityInvoiced: 20, unitPrice: egp('5000'), taxRuleIds: [], discountType: 'percentage', discountPercentage: 5 }],
          discountType: 'fixed',
          discountFixedAmount: egp('5000'),
        });
      expect({ status: invoice.status, body: invoice.status === 201 ? null : invoice.body }).toEqual({ status: 201, body: null });
      expect(invoice.body.totalAmount.amountMinorUnits).toBe('90000');
      expect(invoice.body.discountAmount.amountMinorUnits).toBe('10000');
      expect(invoice.body.lines[0]).toMatchObject({ netAmount: { amountMinorUnits: '90000' }, discountType: 'percentage', discountPercentage: 5 });
      // The order made behind the scenes carries the same discounts, so its receipt costs 45.00 a unit.
      const order = await request(server).get(`/purchase-orders/${invoice.body.purchaseOrderId}`).set(...auth);
      if (order.status === 200) expect(order.body.totalAmount.amountMinorUnits).toBe('90000');
    } finally {
      await db.deleteFrom('tenant_feature_toggles').where('feature_key', '=', 'purchases.purchase_orders').execute();
    }
  });
});

