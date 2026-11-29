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
 * Flexible purchase returns (gap #72, migration 0153), in each of the four ways a tenant can run Purchases
 * (purchase orders on / off × goods receipts on / off): a return belongs to a supplier and a warehouse and is spread
 * over that supplier's receipts newest first, or narrowed to one invoice / one receipt; lots can be picked (serials
 * must be); a draft is edited and numbered only when confirmed.
 */
describe('Flexible purchase returns (e2e)', () => {
  let app: INestApplication;
  let owner: LoggedInSession;
  let db: Kysely<TenantDatabase>;
  const schema = () => process.env.TEST_E2E_TENANT_SCHEMA as string;
  const egp = (minor: string) => ({ amountMinorUnits: minor, currency: 'EGP' });
  const toggleKeys = ['purchases.purchase_orders', 'purchases.goods_receipts'];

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

  // Each test sets the purchase modules it runs under; other e2e files must not switch them meanwhile.
  serializeModuleToggles(() => db, toggleKeys);
  // The token carries the modules that were off at sign-in: sign in again under the lock, with the defaults back.
  beforeEach(async () => {
    owner = await loginAs(app, schema(), E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD);
  });

  async function setModules(purchaseOrders: boolean, goodsReceipts: boolean): Promise<void> {
    for (const [key, enabled] of [
      ['purchases.purchase_orders', purchaseOrders],
      ['purchases.goods_receipts', goodsReceipts],
    ] as const) {
      await db
        .insertInto('tenant_feature_toggles')
        .values({ feature_key: key, enabled })
        .onConflict((oc) => oc.column('feature_key').doUpdateSet({ enabled }))
        .execute();
    }
  }

  async function waitForProcessed(eventType: string, entityId: string): Promise<void> {
    for (let i = 0; i < 40; i += 1) {
      const rows = await db.selectFrom('outbox_events').select(['status', 'payload']).where('event_type', '=', eventType).execute();
      const mine = rows.filter((r) => (r.payload as { entityId?: string }).entityId === entityId);
      if (mine.length > 0 && mine.every((r) => r.status === 'processed')) return;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error(`${eventType} for ${entityId} was not processed`);
  }

  async function onHand(variantId: string, warehouseId: string): Promise<number> {
    const row = await db
      .selectFrom('stock_levels')
      .select('quantity_on_hand')
      .where('product_variant_id', '=', variantId)
      .where('warehouse_id', '=', warehouseId)
      .executeTakeFirst();
    return Number(row?.quantity_on_hand ?? 0);
  }

  async function lotOnHand(variantId: string, lotNumber: string): Promise<number> {
    const rows = await db
      .selectFrom('stock_lot_levels as l')
      .innerJoin('stock_lots as s', 's.id', 'l.stock_lot_id')
      .select('l.quantity_on_hand')
      .where('s.product_variant_id', '=', variantId)
      .where('s.lot_number', '=', lotNumber)
      .execute();
    return rows.reduce((sum, row) => sum + Number(row.quantity_on_hand), 0);
  }

  /** The goods an invoice's own receipt brought in are in stock (the movement is written through the outbox). */
  async function stockArrived(invoiceId: string): Promise<void> {
    for (const receipt of await db.selectFrom('goods_receipts').select('id').where('source_purchase_invoice_id', '=', invoiceId).execute()) {
      await waitForProcessed('purchases.goods_receipt.confirmed', receipt.id);
    }
  }

  /** A posted direct invoice (purchase orders off) of one line. */
  async function directInvoice(supplierId: string, warehouseId: string, line: Record<string, unknown>, date: string): Promise<string> {
    const auth = authHeader(owner);
    const invoice = await request(app.getHttpServer())
      .post('/purchase-invoices')
      .set(...auth)
      .send({ supplierId, warehouseId, invoiceDate: date, directLines: [{ taxRuleIds: [], ...line }] });
    expect({ status: invoice.status, body: invoice.status === 201 ? null : invoice.body }).toEqual({ status: 201, body: null });
    await request(app.getHttpServer()).post(`/purchase-invoices/${invoice.body.id}/post`).set(...auth).expect(201);
    await stockArrived(invoice.body.id as string);
    return invoice.body.id as string;
  }

  async function basics(prefix: string) {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const s = `${prefix}${Date.now().toString().slice(-6)}`;
    const supplier = await request(server).post('/suppliers').set(...auth).send({ name: `مورد مرتجع ${s}`, defaultCurrency: 'EGP' }).expect(201);
    const product = await request(server).post('/products').set(...auth).send({ code: `RA-${s}`, name: `صنف مرتجع ${s}` }).expect(201);
    const warehouse = await request(server).post('/warehouses').set(...auth).send({ code: `RW-${s}`, name: `مخزن مرتجع ${s}` }).expect(201);
    return { s, supplierId: supplier.body.id as string, variantId: product.body.variants[0].id as string, warehouseId: warehouse.body.id as string };
  }

  it('orders off, receipts off (a distributor): spread over two invoices newest first, edited as a draft, numbered at confirm', async () => {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    await setModules(false, false);
    const { supplierId, variantId, warehouseId } = await basics('A');
    const older = await directInvoice(supplierId, warehouseId, { productVariantId: variantId, quantityInvoiced: 5, unitPrice: egp('1000') }, '2026-11-01');
    const newer = await directInvoice(supplierId, warehouseId, { productVariantId: variantId, quantityInvoiced: 8, unitPrice: egp('1200') }, '2026-11-02');
    const [olderReceipt, newerReceipt] = await Promise.all(
      [older, newer].map((id) => db.selectFrom('goods_receipts').select('id').where('source_purchase_invoice_id', '=', id).executeTakeFirstOrThrow()),
    );

    const returnable = await request(server).get(`/purchase-returns/returnable?supplierId=${supplierId}&warehouseId=${warehouseId}`).set(...auth).expect(200);
    expect(returnable.body).toEqual([expect.objectContaining({ productVariantId: variantId, returnableBase: 13 })]);

    // More than was bought from this supplier into this warehouse is refused.
    const tooMuch = await request(server)
      .post('/purchase-returns')
      .set(...auth)
      .send({ supplierId, warehouseId, lines: [{ productVariantId: variantId, quantity: 14 }] })
      .expect(422);
    expect(tooMuch.body.code).toBe('PURCHASE_RETURN.NOT_ENOUGH_RETURNABLE');

    const draft = await request(server)
      .post('/purchase-returns')
      .set(...auth)
      .send({ supplierId, warehouseId, returnDate: '2026-11-03', lines: [{ productVariantId: variantId, quantity: 4, reason: 'تالف' }] })
      .expect(201);
    expect(draft.body.returnNumber).toMatch(/^DRAFT-\d{6}$/);
    expect(draft.body).toMatchObject({ supplierId, warehouseId, goodsReceiptId: newerReceipt.id });

    // Edit: 10 → 8 from the newer invoice's receipt, 2 from the older one.
    const edited = await request(server)
      .patch(`/purchase-returns/${draft.body.id}`)
      .set(...auth)
      .send({ supplierId, warehouseId, returnDate: '2026-11-03', lines: [{ productVariantId: variantId, quantity: 10, reason: 'تالف' }] })
      .expect(200);
    expect(edited.body.returnNumber).toBe(draft.body.returnNumber);
    expect(edited.body.goodsReceiptId).toBeNull();
    const pieces = await db
      .selectFrom('purchase_return_lines as l')
      .innerJoin('goods_receipt_lines as g', 'g.id', 'l.goods_receipt_line_id')
      .select(['g.goods_receipt_id', 'l.quantity_returned'])
      .where('l.purchase_return_id', '=', draft.body.id)
      .execute();
    expect(pieces.map((p) => [p.goods_receipt_id, Number(p.quantity_returned)]).sort()).toEqual(
      [
        [newerReceipt.id, 8],
        [olderReceipt.id, 2],
      ].sort(),
    );

    const confirmed = await request(server).post(`/purchase-returns/${draft.body.id}/confirm`).set(...auth);
    expect({ status: confirmed.status, body: confirmed.status === 201 ? null : confirmed.body }).toEqual({ status: 201, body: null });
    expect(confirmed.body.returnNumber).not.toMatch(/^DRAFT-/);
    await waitForProcessed('purchases.purchase_return.confirmed', draft.body.id);
    expect(await onHand(variantId, warehouseId)).toBe(3);
    // The debit note is each piece at its own invoice's price: 8 × 12.00 + 2 × 10.00 = 116.00.
    const note = await db.selectFrom('purchase_debit_notes').select(['grand_total']).where('purchase_return_id', '=', draft.body.id).executeTakeFirstOrThrow();
    expect(note.grand_total).toBe('11600');

    // Only what is left can go back now; and from the older invoice only its own 3.
    const fromOlder = await request(server).get(`/purchase-returns/returnable?sourcePurchaseInvoiceId=${older}`).set(...auth).expect(200);
    expect(fromOlder.body[0].returnableBase).toBe(3);
    const fromInvoice = await request(server)
      .post('/purchase-returns')
      .set(...auth)
      .send({ sourcePurchaseInvoiceId: older, lines: [{ productVariantId: variantId, quantity: 3 }] })
      .expect(201);
    expect(fromInvoice.body).toMatchObject({ sourcePurchaseInvoiceId: older, warehouseId, goodsReceiptId: olderReceipt.id });

    // A confirmed return is not edited.
    const late = await request(server)
      .patch(`/purchase-returns/${draft.body.id}`)
      .set(...auth)
      .send({ supplierId, warehouseId, lines: [{ productVariantId: variantId, quantity: 1 }] })
      .expect(422);
    expect(late.body.code).toBe('PURCHASE_RETURN.NOT_EDITABLE');
  });

  it('lots can be picked (expired ones too), and serials must be', async () => {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    await setModules(false, false);
    const { s, supplierId, warehouseId } = await basics('L');
    const lotProduct = await request(server).post('/products').set(...auth).send({ code: `RL-${s}`, name: `صنف دفعات ${s}`, trackingType: 'lot' }).expect(201);
    const serialProduct = await request(server).post('/products').set(...auth).send({ code: `RS-${s}`, name: `صنف سيريال ${s}`, trackingType: 'serial' }).expect(201);
    const lotVariant = lotProduct.body.variants[0].id as string;
    const serialVariant = serialProduct.body.variants[0].id as string;
    await directInvoice(
      supplierId,
      warehouseId,
      {
        productVariantId: lotVariant,
        quantityInvoiced: 10,
        unitPrice: egp('500'),
        lots: [
          { lotNumber: `OLD-${s}`, expiryDate: '2026-01-31', quantity: 4 },
          { lotNumber: `NEW-${s}`, expiryDate: '2027-12-31', quantity: 6 },
        ],
      },
      '2026-11-01',
    );
    await directInvoice(
      supplierId,
      warehouseId,
      { productVariantId: serialVariant, quantityInvoiced: 2, unitPrice: egp('5000'), lots: [{ lotNumber: `S1-${s}`, expiryDate: null, quantity: 1 }, { lotNumber: `S2-${s}`, expiryDate: null, quantity: 1 }] },
      '2026-11-01',
    );

    // The expired lot goes back, as picked.
    const lotReturn = await request(server)
      .post('/purchase-returns')
      .set(...auth)
      .send({ supplierId, warehouseId, lines: [{ productVariantId: lotVariant, quantity: 3, lots: [{ lotNumber: `OLD-${s}`, quantity: 3 }] }] })
      .expect(201);
    expect(lotReturn.body.lines[0].lots).toEqual([{ lotNumber: `OLD-${s}`, quantity: 3 }]);
    await request(server).post(`/purchase-returns/${lotReturn.body.id}/confirm`).set(...auth).expect(201);
    await waitForProcessed('purchases.purchase_return.confirmed', lotReturn.body.id);
    expect(await lotOnHand(lotVariant, `OLD-${s}`)).toBe(1);
    expect(await lotOnHand(lotVariant, `NEW-${s}`)).toBe(6);

    // Lots that don't add up are refused.
    const mismatch = await request(server)
      .post('/purchase-returns')
      .set(...auth)
      .send({ supplierId, warehouseId, lines: [{ productVariantId: lotVariant, quantity: 2, lots: [{ lotNumber: `NEW-${s}`, quantity: 1 }] }] })
      .expect(422);
    expect(mismatch.body.code).toBe('PURCHASE_RETURN.LOTS_QUANTITY_MISMATCH');

    // A serial item names its serials.
    const noSerials = await request(server)
      .post('/purchase-returns')
      .set(...auth)
      .send({ supplierId, warehouseId, lines: [{ productVariantId: serialVariant, quantity: 1 }] })
      .expect(422);
    expect(noSerials.body.code).toBe('PURCHASE_RETURN.SERIALS_REQUIRED');
    const serialReturn = await request(server)
      .post('/purchase-returns')
      .set(...auth)
      .send({ supplierId, warehouseId, lines: [{ productVariantId: serialVariant, quantity: 1, lots: [{ lotNumber: `S2-${s}`, quantity: 1 }] }] })
      .expect(201);
    await request(server).post(`/purchase-returns/${serialReturn.body.id}/confirm`).set(...auth).expect(201);
    await waitForProcessed('purchases.purchase_return.confirmed', serialReturn.body.id);
    expect(await lotOnHand(serialVariant, `S2-${s}`)).toBe(0);
    expect(await lotOnHand(serialVariant, `S1-${s}`)).toBe(1);
  });

  it('orders on, receipts on: one return spans two receipts of an order; a receipt-scoped return takes only that receipt', async () => {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    await setModules(true, true);
    const { supplierId, variantId, warehouseId } = await basics('B');
    const order = await request(server)
      .post('/purchase-orders')
      .set(...auth)
      .send({ supplierId, lines: [{ productVariantId: variantId, quantity: 10, unitPrice: egp('1000') }] })
      .expect(201);
    await request(server).post(`/purchase-orders/${order.body.id}/confirm`).set(...auth).expect(201);
    const lineId = order.body.lines[0].id as string;
    const receive = async (quantity: number, date: string) => {
      const receipt = await request(server)
        .post('/goods-receipts')
        .set(...auth)
        .send({ purchaseOrderId: order.body.id, warehouseId, receivedDate: date, lines: [{ purchaseOrderLineId: lineId, quantityReceived: quantity }] })
        .expect(201);
      await request(server).post(`/goods-receipts/${receipt.body.id}/confirm`).set(...auth).expect(201);
      await waitForProcessed('purchases.goods_receipt.confirmed', receipt.body.id);
      return receipt.body.id as string;
    };
    const first = await receive(4, '2026-11-01');
    await receive(6, '2026-11-02');

    const scoped = await request(server).get(`/purchase-returns/returnable?goodsReceiptId=${first}`).set(...auth).expect(200);
    expect(scoped.body[0].returnableBase).toBe(4);
    const tooMuchFromFirst = await request(server)
      .post('/purchase-returns')
      .set(...auth)
      .send({ goodsReceiptId: first, lines: [{ productVariantId: variantId, quantity: 5 }] })
      .expect(422);
    expect(tooMuchFromFirst.body.code).toBe('PURCHASE_RETURN.NOT_ENOUGH_RETURNABLE');

    const spanning = await request(server)
      .post('/purchase-returns')
      .set(...auth)
      .send({ supplierId, warehouseId, lines: [{ productVariantId: variantId, quantity: 8 }] })
      .expect(201);
    expect(spanning.body.goodsReceiptId).toBeNull();
    expect(spanning.body.lines).toHaveLength(2);
    await request(server).post(`/purchase-returns/${spanning.body.id}/confirm`).set(...auth).expect(201);
    await waitForProcessed('purchases.purchase_return.confirmed', spanning.body.id);
    expect(await onHand(variantId, warehouseId)).toBe(2);
    // The return shows on the older receipt too (one of its lines is there).
    const onFirst = await request(server).get(`/purchase-returns?goodsReceiptId=${first}`).set(...auth).expect(200);
    expect(onFirst.body.map((r: { id: string }) => r.id)).toContain(spanning.body.id);
  });

  it('orders on, receipts off: a return from the invoice of an order takes the goods its own receipt brought in', async () => {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    await setModules(true, false);
    const { supplierId, variantId, warehouseId } = await basics('C');
    const order = await request(server)
      .post('/purchase-orders')
      .set(...auth)
      .send({ supplierId, lines: [{ productVariantId: variantId, quantity: 10, unitPrice: egp('1000') }] })
      .expect(201);
    await request(server).post(`/purchase-orders/${order.body.id}/confirm`).set(...auth).expect(201);
    const invoice = await request(server)
      .post('/purchase-invoices')
      .set(...auth)
      .send({ purchaseOrderId: order.body.id, warehouseId, invoiceDate: '2026-11-02', lines: [{ purchaseOrderLineId: order.body.lines[0].id, quantityInvoiced: 6, taxRuleIds: [] }] })
      .expect(201);
    await request(server).post(`/purchase-invoices/${invoice.body.id}/post`).set(...auth).expect(201);
    await stockArrived(invoice.body.id);

    const fromInvoice = await request(server)
      .post('/purchase-returns')
      .set(...auth)
      .send({ sourcePurchaseInvoiceId: invoice.body.id, lines: [{ productVariantId: variantId, quantity: 2 }] })
      .expect(201);
    expect(fromInvoice.body.warehouseId).toBe(warehouseId);
    await request(server).post(`/purchase-returns/${fromInvoice.body.id}/confirm`).set(...auth).expect(201);
    await waitForProcessed('purchases.purchase_return.confirmed', fromInvoice.body.id);
    expect(await onHand(variantId, warehouseId)).toBe(4);
    const note = await db.selectFrom('purchase_debit_notes').select('grand_total').where('purchase_return_id', '=', fromInvoice.body.id).executeTakeFirstOrThrow();
    expect(note.grand_total).toBe('2000');
  });

  it('orders off, receipts on: goods received by hand against a direct invoice\'s order go back by supplier', async () => {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    await setModules(false, true);
    const { supplierId, variantId, warehouseId } = await basics('D');
    const invoice = await request(server)
      .post('/purchase-invoices')
      .set(...auth)
      .send({ supplierId, invoiceDate: '2026-11-02', directLines: [{ productVariantId: variantId, quantityInvoiced: 5, unitPrice: egp('1000'), taxRuleIds: [] }] })
      .expect(201);
    await request(server).post(`/purchase-invoices/${invoice.body.id}/post`).set(...auth).expect(201);
    const orderLine = await db.selectFrom('purchase_order_lines').select('id').where('purchase_order_id', '=', invoice.body.purchaseOrderId).executeTakeFirstOrThrow();
    const receipt = await request(server)
      .post('/goods-receipts')
      .set(...auth)
      .send({ purchaseOrderId: invoice.body.purchaseOrderId, warehouseId, receivedDate: '2026-11-03', lines: [{ purchaseOrderLineId: orderLine.id, quantityReceived: 5 }] })
      .expect(201);
    await request(server).post(`/goods-receipts/${receipt.body.id}/confirm`).set(...auth).expect(201);
    await waitForProcessed('purchases.goods_receipt.confirmed', receipt.body.id);

    const back = await request(server)
      .post('/purchase-returns')
      .set(...auth)
      .send({ supplierId, warehouseId, lines: [{ productVariantId: variantId, quantity: 5 }] })
      .expect(201);
    await request(server).post(`/purchase-returns/${back.body.id}/confirm`).set(...auth).expect(201);
    await waitForProcessed('purchases.purchase_return.confirmed', back.body.id);
    expect(await onHand(variantId, warehouseId)).toBe(0);
  });
});
