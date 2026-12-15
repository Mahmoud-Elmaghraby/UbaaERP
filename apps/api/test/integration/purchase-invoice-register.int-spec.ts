import { randomUUID } from 'node:crypto';
import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../src/database/tenant/kysely-client';
import { PurchaseInvoiceRegisterService } from '../../src/modules/purchases/application/services/purchase-invoice-register.service';
import { readPurchaseInvoiceBalances } from '../../src/modules/purchases/application/services/purchase-invoice-balances';
import { mainBranchId, openIntegrationDb, uniqueSuffix } from './tenant-db';

/**
 * Gap #83: the purchase-invoice register is one SQL query that gives exactly what readPurchaseInvoiceBalances (the
 * payment-validation source of truth) gives: paid, the order's debit notes spread oldest invoice first, open amount —
 * and pages with the whole result's count and totals, branch limits in the query.
 */
describe('Purchase invoice register in SQL (integration, real Postgres)', () => {
  let db: Kysely<TenantDatabase>;
  const register = new PurchaseInvoiceRegisterService();
  let supplier: string;
  let orderId: string;
  const ids: Record<string, string> = {};
  let otherBranch: string;

  async function invoice(orderLineId: string, variantId: string, amount: number, date: string, branchId: string | null, status = 'posted'): Promise<string> {
    const id = randomUUID();
    await db
      .insertInto('purchase_invoices')
      .values({ id, invoice_number: `PIR-${uniqueSuffix()}`, supplier_invoice_number: `S-${uniqueSuffix()}`, purchase_order_id: orderId, status, invoice_date: date, due_date: null, notes: null, custom_fields: '{}', branch_id: branchId })
      .execute();
    await db
      .insertInto('purchase_invoice_lines')
      .values({ id: randomUUID(), purchase_invoice_id: id, purchase_order_line_id: orderLineId, product_variant_id: variantId, quantity_invoiced: '1', unit_price_amount: String(amount), unit_price_currency: 'EGP', notes: null, unit_of_measure_id: null, net_amount: String(amount) })
      .execute();
    return id;
  }

  beforeAll(async () => {
    db = openIntegrationDb();
    const s = uniqueSuffix();
    otherBranch = randomUUID();
    await db.insertInto('branches').values({ id: otherBranch, name: `PB ${s}`, code: `PB-${s}`, address: null, is_active: true, custom_fields: '{}' }).execute();
    const unitId = randomUUID();
    await db.insertInto('units_of_measure').values({ id: unitId, name: `pu-${s}`, symbol: `pu${s}`, is_active: true, conversion_factor: '1' }).execute();
    const productId = randomUUID();
    await db.insertInto('products').values({ id: productId, code: `PR-${s}`, name: 'P', unit_of_measure_id: unitId, tracking_type: 'none', item_type: 'stock', is_active: true, track_variants: false }).execute();
    const variantId = randomUUID();
    await db.insertInto('product_variants').values({ id: variantId, product_id: productId, sku: `PR-${s}`, is_active: true }).execute();
    supplier = randomUUID();
    await db
      .insertInto('suppliers')
      .values({ id: supplier, name: `مورد ${s}`, code: `SUP-${s}`, contact_person: null, email: null, phone: null, address: null, tax_number: null, withholding_tax_rule_id: null, default_currency: 'EGP', payment_terms_days: 30, notes: null, is_active: true, custom_fields: '{}', opening_balance_currency: null, opening_balance_date: null })
      .execute();
    orderId = randomUUID();
    await db.insertInto('purchase_orders').values({ id: orderId, po_number: `PO-${s}`, supplier_id: supplier, source_quotation_id: null, status: 'confirmed', expected_delivery_date: null, notes: null, custom_fields: '{}', branch_id: null }).execute();
    const orderLineId = randomUUID();
    await db
      .insertInto('purchase_order_lines')
      .values({ id: orderLineId, purchase_order_id: orderId, product_variant_id: variantId, quantity: '10', unit_price_amount: '1000', unit_price_currency: 'EGP', notes: null, unit_of_measure_id: null })
      .execute();

    ids.old = await invoice(orderLineId, variantId, 10000, '2026-11-01', null);
    ids.newer = await invoice(orderLineId, variantId, 6000, '2026-11-02', null);
    ids.draft = await invoice(orderLineId, variantId, 500, '2026-11-03', null, 'draft');
    ids.otherBranch = await invoice(orderLineId, variantId, 2000, '2026-11-04', otherBranch);

    // 4,000 paid on the oldest.
    const paymentId = randomUUID();
    await db
      .insertInto('supplier_payments')
      .values({ id: paymentId, payment_number: `SP-${s}`, supplier_id: supplier, status: 'posted', payment_date: '2026-11-05', payment_method: 'cash', reference_number: null, amount_amount: '4000', amount_currency: 'EGP', treasury_id: null, notes: null, custom_fields: '{}', branch_id: null })
      .execute();
    await db.insertInto('supplier_payment_allocations').values({ id: randomUUID(), supplier_payment_id: paymentId, purchase_invoice_id: ids.old, allocated_amount_amount: '4000', allocated_amount_currency: 'EGP' }).execute();

    // A purchase return's debit note of 7,000 (6,000 net + 1,000 VAT) on the order.
    const warehouseId = randomUUID();
    await db.insertInto('warehouses').values({ id: warehouseId, name: `PW ${s}`, code: `PW-${s}`, address: null, branch_id: await mainBranchId(db), is_active: true, custom_fields: '{}' }).execute();
    const receiptId = randomUUID();
    await db.insertInto('goods_receipts').values({ id: receiptId, receipt_number: `GR-${s}`, purchase_order_id: orderId, warehouse_id: warehouseId, status: 'confirmed', received_date: '2026-11-01', notes: null, custom_fields: '{}', exchange_rate: null }).execute();
    const receiptLineId = randomUUID();
    await db.insertInto('goods_receipt_lines').values({ id: receiptLineId, goods_receipt_id: receiptId, purchase_order_line_id: orderLineId, product_variant_id: variantId, quantity_received: '10', unit_cost_amount: '1000', unit_cost_currency: 'EGP', notes: null, unit_of_measure_id: null }).execute();
    const returnId = randomUUID();
    await db.insertInto('purchase_returns').values({ id: returnId, return_number: `PRT-${s}`, goods_receipt_id: receiptId, supplier_id: supplier, warehouse_id: warehouseId, status: 'confirmed', return_date: '2026-11-06', notes: null, custom_fields: '{}', branch_id: null }).execute();
    const returnLineId = randomUUID();
    await db.insertInto('purchase_return_lines').values({ id: returnLineId, purchase_return_id: returnId, goods_receipt_line_id: receiptLineId, product_variant_id: variantId, quantity_returned: '6', reason: null, notes: null, unit_of_measure_id: null }).execute();
    const noteId = randomUUID();
    await db.insertInto('purchase_debit_notes').values({ id: noteId, debit_note_number: `DN-${s}`, purchase_return_id: returnId, supplier_id: supplier, debit_note_date: '2026-11-06', currency: 'EGP', branch_id: null }).execute();
    await db
      .insertInto('purchase_debit_note_lines')
      .values({
        id: randomUUID(), purchase_debit_note_id: noteId, purchase_return_line_id: returnLineId, purchase_order_line_id: orderLineId, product_variant_id: variantId, base_quantity: '6', net_amount: '6000',
        taxes: JSON.stringify([{ taxRuleId: randomUUID(), name: 'VAT', kind: 'vat', rate: '14', etaType: null, etaSubtype: null, baseMinorUnits: '6000', amountMinorUnits: '1000' }]),
      })
      .execute();
  });

  afterAll(async () => {
    await db.destroy();
  });

  it('gives exactly what readPurchaseInvoiceBalances gives', async () => {
    const truth = await readPurchaseInvoiceBalances(db, [orderId]);
    const rows = await register.invoices(db, { supplierId: supplier });
    for (const row of rows.filter((r) => r.status === 'posted')) {
      const expected = truth.get(row.id)!;
      expect({ id: row.id, paid: row.paidMinorUnits, debited: row.debitedMinorUnits, outstanding: row.outstandingMinorUnits }).toEqual({
        id: row.id,
        paid: expected.paid.toMinorUnits().toString(),
        debited: expected.debited.toMinorUnits().toString(),
        outstanding: expected.outstanding.toMinorUnits().toString(),
      });
    }
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(ids.old)).toMatchObject({ paidMinorUnits: '4000', debitedMinorUnits: '6000', outstandingMinorUnits: '0' });
    expect(byId.get(ids.newer)).toMatchObject({ debitedMinorUnits: '1000', outstandingMinorUnits: '5000', dueDate: '2026-12-02' });
  });

  it('pages with the whole result’s count and totals; open-only and branch limits in the query', async () => {
    const page = await register.invoicePage(db, { supplierId: supplier }, { limit: 1, offset: 0 });
    expect(page.items).toHaveLength(1);
    expect(page.total).toBe(4);
    expect(page.totals).toEqual([{ currency: 'EGP', count: 4, totalMinorUnits: '18500', outstandingMinorUnits: '7000' }]);
    expect(page.statusCounts).toEqual({ all: 4, draft: 1, posted: 3, cancelled: 0, unpaid: 2 });
    const open = await register.invoices(db, { supplierId: supplier, openOnly: true, sort: 'outstanding_desc' });
    expect(open.map((r) => r.id)).toEqual([ids.newer, ids.otherBranch]);
    const main = await mainBranchId(db);
    const other = await register.invoices(db, { supplierId: supplier, scope: { branchIds: [otherBranch], mainBranchId: main } });
    expect(other.map((r) => r.id)).toEqual([ids.otherBranch]);
  });

  it('shows, filters and counts a cancelled (voided) posted invoice as cancelled, with nothing outstanding', async () => {
    const orderLineId = (await db.selectFrom('purchase_order_lines').select('id').where('purchase_order_id', '=', orderId).executeTakeFirstOrThrow()).id;
    const variantId = (await db.selectFrom('purchase_order_lines').select('product_variant_id').where('id', '=', orderLineId).executeTakeFirstOrThrow()).product_variant_id;
    const voided = await invoice(orderLineId, variantId, 900, '2026-11-20', null);
    await db.updateTable('purchase_invoices').set({ grand_total: '900', void_date: '2026-11-21', void_reason: 'duplicate', voided_at: new Date() }).where('id', '=', voided).execute();

    const page = await register.invoicePage(db, { supplierId: supplier }, { limit: 50, offset: 0 });
    expect(page.statusCounts).toEqual({ all: 5, draft: 1, posted: 3, cancelled: 1, unpaid: 2 });
    expect(page.items.find((r) => r.id === voided)).toMatchObject({ status: 'cancelled', outstandingMinorUnits: '0' });
    const cancelled = await register.invoices(db, { supplierId: supplier, status: 'cancelled' });
    expect(cancelled.map((r) => r.id)).toEqual([voided]);
    const posted = await register.invoices(db, { supplierId: supplier, status: 'posted' });
    expect(posted.map((r) => r.id)).not.toContain(voided);
  });
});
