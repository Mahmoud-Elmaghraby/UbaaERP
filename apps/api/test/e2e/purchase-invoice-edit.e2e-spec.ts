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
 * Editing a draft purchase invoice, and numbers at posting (gap #73, migration 0152): a direct invoice (purchase
 * orders and goods receipts off, as at a distributor) is edited — its hidden order and draft receipt follow it with
 * their numbers kept, the edit is audited field by field, and the official number is only taken when it is posted,
 * so a deleted draft leaves no gap. An invoice of a real order is edited within that order only.
 */
describe('Purchase invoice draft edit (e2e)', () => {
  let app: INestApplication;
  let owner: LoggedInSession;
  let db: Kysely<TenantDatabase>;
  const schema = () => process.env.TEST_E2E_TENANT_SCHEMA as string;
  const egp = (minor: string) => ({ amountMinorUnits: minor, currency: 'EGP' });
  const toggles = ['purchases.purchase_orders', 'purchases.goods_receipts'];

  beforeAll(async () => {
    app = await createE2eApp();
    owner = await loginAs(app, schema(), E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD);
    db = createTenantKyselyClient(mustGetTestDatabaseUrl(), schema());
  });

  afterAll(async () => {
    await db.destroy();
    await app.close();
  });

  // Each test sets the purchase modules it runs under; other e2e files must not switch them meanwhile.
  serializeModuleToggles(() => db, toggles);
  // The token carries the modules that were off at sign-in: sign in again under the lock, with the defaults back.
  beforeEach(async () => {
    owner = await loginAs(app, schema(), E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD);
  });

  async function setToggles(enabled: boolean): Promise<void> {
    for (const key of toggles) {
      await db
        .insertInto('tenant_feature_toggles')
        .values({ feature_key: key, enabled })
        .onConflict((oc) => oc.column('feature_key').doUpdateSet({ enabled }))
        .execute();
    }
  }

  /** One module on / off: purchases.purchase_orders or purchases.goods_receipts. */
  async function setToggle(key: string, enabled: boolean): Promise<void> {
    await db
      .insertInto('tenant_feature_toggles')
      .values({ feature_key: key, enabled })
      .onConflict((oc) => oc.column('feature_key').doUpdateSet({ enabled }))
      .execute();
  }

  async function waitFor<T>(read: () => Promise<T | undefined>, what: string): Promise<T> {
    for (let i = 0; i < 40; i += 1) {
      const value = await read();
      if (value !== undefined) return value;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error(`${what} did not happen`);
  }

  const trailingNumber = (value: string) => Number(/(\d+)$/.exec(value)![1]);

  it('a direct draft is edited in place, audited, and numbered only when posted', async () => {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const s = Date.now().toString().slice(-6);
    // Accounting settings are created with the template's defaults the first time they are read (as the app does).
    await request(server).get('/accounting-settings').set(...auth).expect(200);
    await setToggles(false);

    const supplier = await request(server).post('/suppliers').set(...auth).send({ name: `مورد تعديل ${s}`, defaultCurrency: 'EGP' }).expect(201);
    const productA = await request(server).post('/products').set(...auth).send({ code: `EA-${s}`, name: `صنف تعديل أ ${s}` }).expect(201);
    const productB = await request(server).post('/products').set(...auth).send({ code: `EB-${s}`, name: `صنف تعديل ب ${s}` }).expect(201);
    const variantA = productA.body.variants[0].id as string;
    const variantB = productB.body.variants[0].id as string;
    const warehouse = await request(server).post('/warehouses').set(...auth).send({ code: `EW-${s}`, name: `مخزن تعديل ${s}` }).expect(201);

    // 10 × 50.00 = 500.00.
    const created = await request(server)
      .post('/purchase-invoices')
      .set(...auth)
      .send({
        supplierId: supplier.body.id,
        warehouseId: warehouse.body.id,
        invoiceDate: '2026-11-05',
        directLines: [{ productVariantId: variantA, quantityInvoiced: 10, unitPrice: egp('5000'), taxRuleIds: [] }],
      });
    expect({ status: created.status, body: created.status === 201 ? null : created.body }).toEqual({ status: 201, body: null });
    const id = created.body.id as string;
    expect(created.body.invoiceNumber).toMatch(/^DRAFT-\d{6}$/);
    expect(created.body.totalAmount.amountMinorUnits).toBe('50000');
    const orderBefore = await db.selectFrom('purchase_orders').select(['id', 'po_number']).where('id', '=', created.body.purchaseOrderId).executeTakeFirstOrThrow();
    const receiptBefore = await db.selectFrom('goods_receipts').select(['id', 'receipt_number']).where('source_purchase_invoice_id', '=', id).executeTakeFirstOrThrow();

    // The edit page reopens it: direct, its supplier and warehouse.
    const opened = await request(server).get(`/purchase-invoices/${id}`).set(...auth).expect(200);
    expect(opened.body.source).toMatchObject({ direct: true, supplierId: supplier.body.id, warehouseId: warehouse.body.id });

    // Edit: A becomes 8 × 55.00 at 10% off (396.00), B is added 4 × 26.00 (104.00); 50.00 (10%) off the invoice → 450.00.
    const edited = await request(server)
      .patch(`/purchase-invoices/${id}`)
      .set(...auth)
      .send({
        supplierId: supplier.body.id,
        warehouseId: warehouse.body.id,
        invoiceDate: '2026-11-06',
        supplierInvoiceNumber: `S-${s}`,
        notes: 'معدلة',
        directLines: [
          { productVariantId: variantA, quantityInvoiced: 8, unitPrice: egp('5500'), taxRuleIds: [], discountType: 'percentage', discountPercentage: 10 },
          { productVariantId: variantB, quantityInvoiced: 4, unitPrice: egp('2600'), taxRuleIds: [] },
        ],
        discountType: 'fixed',
        discountFixedAmount: egp('5000'),
      });
    expect({ status: edited.status, body: edited.status === 200 ? null : edited.body }).toEqual({ status: 200, body: null });
    expect(edited.body).toMatchObject({ id, invoiceNumber: created.body.invoiceNumber, purchaseOrderId: orderBefore.id, invoiceDate: '2026-11-06', notes: 'معدلة' });
    expect(edited.body.totalAmount.amountMinorUnits).toBe('45000');
    expect(edited.body.lines).toHaveLength(2);

    // Stored totals (0148) follow the new lines.
    const stored = await db.selectFrom('purchase_invoices').select(['grand_total', 'status']).where('id', '=', id).executeTakeFirstOrThrow();
    expect(stored).toEqual({ grand_total: '45000', status: 'draft' });
    // The hidden order and the draft receipt follow, with their numbers kept (nothing burnt).
    const orderAfter = await db.selectFrom('purchase_orders').select(['po_number', 'discount_fixed_amount']).where('id', '=', orderBefore.id).executeTakeFirstOrThrow();
    expect(orderAfter).toEqual({ po_number: orderBefore.po_number, discount_fixed_amount: '5000' });
    const receipts = await db.selectFrom('goods_receipts').select(['id', 'receipt_number', 'status']).where('source_purchase_invoice_id', '=', id).execute();
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({ receipt_number: receiptBefore.receipt_number, status: 'draft' });
    const receiptLines = await db
      .selectFrom('goods_receipt_lines')
      .select(['product_variant_id', 'quantity_received', 'unit_cost_amount'])
      .where('goods_receipt_id', '=', receipts[0]!.id)
      .execute();
    // Net unit costs: A 396.00 − its 39.60 share = 356.40 / 8 = 44.55; B 104.00 − 10.40 = 93.60 / 4 = 23.40.
    expect(receiptLines.map((l) => [l.product_variant_id, Number(l.quantity_received), l.unit_cost_amount]).sort()).toEqual(
      [
        [variantA, 8, '4455'],
        [variantB, 4, '2340'],
      ].sort(),
    );

    // The edit is in the audit trail, field by field.
    const audit = await waitFor(
      async () =>
        db
          .selectFrom('audit_logs')
          .select(['metadata'])
          .where('entity_type', '=', 'purchase_invoice')
          .where('entity_id', '=', id)
          .where('action', '=', 'updated')
          .executeTakeFirst(),
      'the audit entry',
    );
    const metadata = audit.metadata as { fields?: { field: string }[]; children?: unknown[] };
    expect((metadata.fields ?? []).map((f) => f.field)).toEqual(expect.arrayContaining(['notes', 'supplier_invoice_number']));
    expect((metadata.children ?? []).length).toBeGreaterThan(0);

    // A second draft, deleted: no official number was spent on it.
    const throwaway = await request(server)
      .post('/purchase-invoices')
      .set(...auth)
      .send({ supplierId: supplier.body.id, warehouseId: warehouse.body.id, directLines: [{ productVariantId: variantB, quantityInvoiced: 1, unitPrice: egp('100'), taxRuleIds: [] }] })
      .expect(201);
    await request(server).delete(`/purchase-invoices/${throwaway.body.id}`).set(...auth).expect(204);

    // Posting gives the official number; the next posted invoice takes the very next one.
    const posted = await request(server).post(`/purchase-invoices/${id}/post`).set(...auth).expect(201);
    expect(posted.body.invoiceNumber).not.toMatch(/^DRAFT-/);
    const next = await request(server)
      .post('/purchase-invoices')
      .set(...auth)
      .send({ supplierId: supplier.body.id, warehouseId: warehouse.body.id, directLines: [{ productVariantId: variantB, quantityInvoiced: 1, unitPrice: egp('100'), taxRuleIds: [] }] })
      .expect(201);
    const nextPosted = await request(server).post(`/purchase-invoices/${next.body.id}/post`).set(...auth).expect(201);
    expect(trailingNumber(nextPosted.body.invoiceNumber)).toBe(trailingNumber(posted.body.invoiceNumber) + 1);

    // The stock that entered is the edited quantity.
    const level = await waitFor(
      async () =>
        db
          .selectFrom('stock_levels')
          .select('quantity_on_hand')
          .where('product_variant_id', '=', variantA)
          .where('warehouse_id', '=', warehouse.body.id)
          .executeTakeFirst(),
      'the stock movement',
    );
    expect(Number(level.quantity_on_hand)).toBe(8);

    // A posted invoice is never edited.
    const late = await request(server)
      .patch(`/purchase-invoices/${id}`)
      .set(...auth)
      .send({ supplierId: supplier.body.id, warehouseId: warehouse.body.id, directLines: [{ productVariantId: variantA, quantityInvoiced: 1, unitPrice: egp('100'), taxRuleIds: [] }] })
      .expect(422);
    expect(late.body.code).toBe('PURCHASE_INVOICE.NOT_EDITABLE');
  });

  it("an invoice of a purchase order is edited within that order, and can't move to another", async () => {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const s = Date.now().toString().slice(-6);
    await setToggles(true);

    const supplier = await request(server).post('/suppliers').set(...auth).send({ name: `مورد أمر ${s}`, defaultCurrency: 'EGP' }).expect(201);
    const product = await request(server).post('/products').set(...auth).send({ code: `EO-${s}`, name: `صنف أمر ${s}` }).expect(201);
    const variant = product.body.variants[0].id as string;
    const makeOrder = async () => {
      const order = await request(server)
        .post('/purchase-orders')
        .set(...auth)
        .send({ supplierId: supplier.body.id, lines: [{ productVariantId: variant, quantity: 10, unitPrice: egp('1000') }] })
        .expect(201);
      await request(server).post(`/purchase-orders/${order.body.id}/confirm`).set(...auth).expect(201);
      return order.body as { id: string; lines: { id: string }[] };
    };
    const order = await makeOrder();
    const other = await makeOrder();

    const invoice = await request(server)
      .post('/purchase-invoices')
      .set(...auth)
      .send({ purchaseOrderId: order.id, lines: [{ purchaseOrderLineId: order.lines[0]!.id, quantityInvoiced: 4, taxRuleIds: [] }] })
      .expect(201);
    expect(invoice.body.totalAmount.amountMinorUnits).toBe('4000');

    const edited = await request(server)
      .patch(`/purchase-invoices/${invoice.body.id}`)
      .set(...auth)
      .send({ lines: [{ purchaseOrderLineId: order.lines[0]!.id, quantityInvoiced: 6, unitPrice: egp('900'), taxRuleIds: [] }] })
      .expect(200);
    expect(edited.body).toMatchObject({ purchaseOrderId: order.id, totalAmount: { amountMinorUnits: '5400' } });

    // More than ordered is refused, as on create.
    const tooMany = await request(server)
      .patch(`/purchase-invoices/${invoice.body.id}`)
      .set(...auth)
      .send({ purchaseOrderId: order.id, lines: [{ purchaseOrderLineId: order.lines[0]!.id, quantityInvoiced: 50, taxRuleIds: [] }] })
      .expect(422);
    expect(tooMany.body.code).toBe('PURCHASE_INVOICE.QUANTITY_EXCEEDS_REMAINING');

    const moved = await request(server)
      .patch(`/purchase-invoices/${invoice.body.id}`)
      .set(...auth)
      .send({ purchaseOrderId: other.id, lines: [{ purchaseOrderLineId: other.lines[0]!.id, quantityInvoiced: 1, taxRuleIds: [] }] })
      .expect(422);
    expect(moved.body.code).toBe('PURCHASE_INVOICE.SOURCE_CHANGED');
  });

  it('purchase orders on, goods receipts off: the invoice of an order keeps its own draft receipt in step, number kept', async () => {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const s = Date.now().toString().slice(-6);
    await setToggle('purchases.purchase_orders', true);
    await setToggle('purchases.goods_receipts', false);

    const supplier = await request(server).post('/suppliers').set(...auth).send({ name: `مورد أمر بلا استلام ${s}`, defaultCurrency: 'EGP' }).expect(201);
    const product = await request(server).post('/products').set(...auth).send({ code: `EG-${s}`, name: `صنف أمر بلا استلام ${s}` }).expect(201);
    const warehouse = await request(server).post('/warehouses').set(...auth).send({ code: `EGW-${s}`, name: `مخزن أمر ${s}` }).expect(201);
    const order = await request(server)
      .post('/purchase-orders')
      .set(...auth)
      .send({ supplierId: supplier.body.id, lines: [{ productVariantId: product.body.variants[0].id, quantity: 10, unitPrice: egp('1000') }] })
      .expect(201);
    await request(server).post(`/purchase-orders/${order.body.id}/confirm`).set(...auth).expect(201);
    const lineId = order.body.lines[0].id as string;

    const invoice = await request(server)
      .post('/purchase-invoices')
      .set(...auth)
      .send({ purchaseOrderId: order.body.id, warehouseId: warehouse.body.id, lines: [{ purchaseOrderLineId: lineId, quantityInvoiced: 3, taxRuleIds: [] }] })
      .expect(201);
    const before = await db.selectFrom('goods_receipts').select(['receipt_number']).where('source_purchase_invoice_id', '=', invoice.body.id).executeTakeFirstOrThrow();

    const opened = await request(server).get(`/purchase-invoices/${invoice.body.id}`).set(...auth).expect(200);
    expect(opened.body.source).toMatchObject({ direct: false, warehouseId: warehouse.body.id });

    await request(server)
      .patch(`/purchase-invoices/${invoice.body.id}`)
      .set(...auth)
      .send({ warehouseId: warehouse.body.id, lines: [{ purchaseOrderLineId: lineId, quantityInvoiced: 7, taxRuleIds: [] }] })
      .expect(200);
    const receipts = await db.selectFrom('goods_receipts').select(['id', 'receipt_number', 'status']).where('source_purchase_invoice_id', '=', invoice.body.id).execute();
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({ receipt_number: before.receipt_number, status: 'draft' });
    const receiptLine = await db.selectFrom('goods_receipt_lines').select('quantity_received').where('goods_receipt_id', '=', receipts[0]!.id).executeTakeFirstOrThrow();
    expect(Number(receiptLine.quantity_received)).toBe(7);
    // The order itself is not touched: still its own number and quantity.
    const orderAfter = await request(server).get(`/purchase-orders/${order.body.id}`).set(...auth).expect(200);
    expect(orderAfter.body).toMatchObject({ poNumber: order.body.poNumber, lines: [{ quantity: 10 }] });
  });

  it('purchase orders off, goods receipts on: a direct draft edits without a warehouse, and stops once its order is received', async () => {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const s = Date.now().toString().slice(-6);
    await setToggle('purchases.purchase_orders', false);
    await setToggle('purchases.goods_receipts', true);

    const supplier = await request(server).post('/suppliers').set(...auth).send({ name: `مورد مباشر باستلام ${s}`, defaultCurrency: 'EGP' }).expect(201);
    const product = await request(server).post('/products').set(...auth).send({ code: `EH-${s}`, name: `صنف مباشر باستلام ${s}` }).expect(201);
    const variant = product.body.variants[0].id as string;
    const warehouse = await request(server).post('/warehouses').set(...auth).send({ code: `EHW-${s}`, name: `مخزن مباشر ${s}` }).expect(201);

    const invoice = await request(server)
      .post('/purchase-invoices')
      .set(...auth)
      .send({ supplierId: supplier.body.id, directLines: [{ productVariantId: variant, quantityInvoiced: 2, unitPrice: egp('1000'), taxRuleIds: [] }] })
      .expect(201);
    // No receipt is made by the invoice: goods receipts are their own documents here.
    expect(await db.selectFrom('goods_receipts').select('id').where('source_purchase_invoice_id', '=', invoice.body.id).execute()).toHaveLength(0);
    const opened = await request(server).get(`/purchase-invoices/${invoice.body.id}`).set(...auth).expect(200);
    expect(opened.body.source).toMatchObject({ direct: true, warehouseId: null });

    const edited = await request(server)
      .patch(`/purchase-invoices/${invoice.body.id}`)
      .set(...auth)
      .send({ supplierId: supplier.body.id, directLines: [{ productVariantId: variant, quantityInvoiced: 5, unitPrice: egp('1000'), taxRuleIds: [] }] })
      .expect(200);
    expect(edited.body.totalAmount.amountMinorUnits).toBe('5000');

    // Goods received against its order by hand: the order no longer follows the invoice.
    const orderLines = await db.selectFrom('purchase_order_lines').select('id').where('purchase_order_id', '=', invoice.body.purchaseOrderId).execute();
    await request(server)
      .post('/goods-receipts')
      .set(...auth)
      .send({ purchaseOrderId: invoice.body.purchaseOrderId, warehouseId: warehouse.body.id, lines: [{ purchaseOrderLineId: orderLines[0]!.id, quantityReceived: 5 }] })
      .expect(201);
    const blocked = await request(server)
      .patch(`/purchase-invoices/${invoice.body.id}`)
      .set(...auth)
      .send({ supplierId: supplier.body.id, directLines: [{ productVariantId: variant, quantityInvoiced: 6, unitPrice: egp('1000'), taxRuleIds: [] }] })
      .expect(422);
    expect(blocked.body.code).toBe('PURCHASE_INVOICE.OWN_ORDER_IN_USE');
  });
});
