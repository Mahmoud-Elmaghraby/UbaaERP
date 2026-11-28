import { randomUUID } from 'node:crypto';
import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../src/database/tenant/kysely-client';
import { SalesRegisterService } from '../../src/modules/sales/application/services/sales-register.service';
import type { CustomerLedgerSource } from '../../src/modules/sales/infrastructure/statements/customer-ledger.source';
import { mainBranchId, openIntegrationDb, uniqueSuffix } from './tenant-db';

/**
 * Gaps #82 / #83 / #59: the invoice register is one SQL query — each invoice's open amount (receipts, then the
 * order's return credit oldest invoice first), paging with the whole result's count and totals, and the branch /
 * reps' own-records limits applied in the query.
 */
describe('Sales invoice register in SQL (integration, real Postgres)', () => {
  let db: Kysely<TenantDatabase>;
  let register: SalesRegisterService;
  const ids: Record<string, string> = {};
  let otherBranch: string;
  let rep: string;
  let customer: string;

  async function insertInvoice(orderId: string, orderLineId: string, variantId: string, amount: number, createdAt: Date, branchId: string | null, status = 'posted'): Promise<string> {
    const id = randomUUID();
    await db
      .insertInto('sales_invoices')
      .values({ id, invoice_number: `REG-${uniqueSuffix()}`, sales_order_id: orderId, status, invoice_date: '2026-11-01', due_date: null, notes: null, custom_fields: '{}', sales_channel_id: null, external_reference: null, branch_id: branchId, created_at: createdAt })
      .execute();
    await db
      .insertInto('sales_invoice_lines')
      .values({ id: randomUUID(), sales_invoice_id: id, sales_order_line_id: orderLineId, product_variant_id: variantId, quantity_invoiced: '1', unit_price_amount: String(amount), unit_price_currency: 'EGP', notes: null, unit_of_measure_id: null, net_amount: String(amount) })
      .execute();
    return id;
  }

  beforeAll(async () => {
    db = openIntegrationDb();
    register = new SalesRegisterService({} as CustomerLedgerSource);
    const s = uniqueSuffix();
    otherBranch = randomUUID();
    await db.insertInto('branches').values({ id: otherBranch, name: `B ${s}`, code: `B-${s}`, address: null, is_active: true, custom_fields: '{}' }).execute();
    rep = randomUUID();
    await db.insertInto('sales_reps').values({ id: rep, code: `R-${s}`, name: 'Rep', phone: null, user_id: null, commission_percentage: null }).execute();
    const unitId = randomUUID();
    await db.insertInto('units_of_measure').values({ id: unitId, name: `u-${s}`, symbol: `u${s}`, is_active: true, conversion_factor: '1' }).execute();
    const productId = randomUUID();
    await db.insertInto('products').values({ id: productId, code: `RG-${s}`, name: 'P', unit_of_measure_id: unitId, tracking_type: 'none', item_type: 'stock', is_active: true, track_variants: false }).execute();
    const variantId = randomUUID();
    await db.insertInto('product_variants').values({ id: variantId, product_id: productId, sku: `RG-${s}`, is_active: true }).execute();
    customer = randomUUID();
    await db
      .insertInto('customers')
      .values({ id: customer, name: `عميل السجل ${s}`, code: `RC-${s}`, customer_type: 'business', contact_person: null, email: null, phone: null, address: null, tax_number: null, withholding_tax_rule_id: null, default_currency: 'EGP', payment_terms_days: null, notes: null, is_active: true, is_system_default: false, custom_fields: '{}', opening_balance_currency: null, opening_balance_date: null, sales_rep_id: rep })
      .execute();
    const orderId = randomUUID();
    await db
      .insertInto('sales_orders')
      .values({ id: orderId, so_number: `RSO-${s}`, customer_id: customer, source_quotation_id: null, status: 'confirmed', currency: 'EGP', discount_type: null, discount_percentage: null, discount_fixed_amount: null, notes: null, custom_fields: '{}', branch_id: null })
      .execute();
    const orderLineId = randomUUID();
    await db
      .insertInto('sales_order_lines')
      .values({ id: orderLineId, sales_order_id: orderId, product_variant_id: variantId, quantity: '10', unit_price_amount: '1000', unit_price_currency: 'EGP', discount_type: null, discount_percentage: null, discount_fixed_amount: null, notes: null, unit_of_measure_id: null })
      .execute();

    // Two posted invoices on the order (oldest 10,000, newer 6,000), a draft, and one in another branch.
    ids.old = await insertInvoice(orderId, orderLineId, variantId, 10000, new Date('2026-11-01T08:00:00Z'), null);
    ids.newer = await insertInvoice(orderId, orderLineId, variantId, 6000, new Date('2026-11-02T08:00:00Z'), null);
    ids.draft = await insertInvoice(orderId, orderLineId, variantId, 500, new Date('2026-11-03T08:00:00Z'), null, 'draft');
    ids.otherBranch = await insertInvoice(orderId, orderLineId, variantId, 2000, new Date('2026-11-04T08:00:00Z'), otherBranch);

    // 4,000 received against the oldest.
    const paymentId = randomUUID();
    await db
      .insertInto('payments_received')
      .values({ id: paymentId, payment_number: `RP-${s}`, customer_id: customer, status: 'posted', payment_date: '2026-11-05', payment_method: 'cash', reference_number: null, amount_amount: '4000', amount_currency: 'EGP', notes: null, custom_fields: '{}', pos_session_id: null, treasury_id: null, branch_id: null })
      .execute();
    await db.insertInto('payment_allocations').values({ id: randomUUID(), payment_received_id: paymentId, sales_invoice_id: ids.old, allocated_amount_amount: '4000', allocated_amount_currency: 'EGP' }).execute();

    // A return credit of 7,000 on the order: settles the oldest's remaining 6,000, then 1,000 of the newer.
    const warehouseId = randomUUID();
    await db.insertInto('warehouses').values({ id: warehouseId, name: `W ${s}`, code: `W-${s}`, address: null, branch_id: await mainBranchId(db), is_active: true, custom_fields: '{}' }).execute();
    const deliveryId = randomUUID();
    await db.insertInto('deliveries').values({ id: deliveryId, delivery_number: `RD-${s}`, sales_order_id: orderId, warehouse_id: warehouseId, status: 'confirmed', delivery_date: '2026-11-01', notes: null, custom_fields: '{}' }).execute();
    const returnId = randomUUID();
    await db.insertInto('sales_returns').values({ id: returnId, return_number: `RR-${s}`, delivery_id: deliveryId, status: 'confirmed', return_date: '2026-11-06', notes: null, custom_fields: '{}', branch_id: null }).execute();
    const noteId = randomUUID();
    await db.insertInto('sales_credit_notes').values({ id: noteId, credit_note_number: `RCN-${s}`, sales_return_id: returnId, customer_id: customer, currency: 'EGP', notes: null, custom_fields: '{}', branch_id: null }).execute();
    const deliveryLineId = randomUUID();
    await db.insertInto('delivery_lines').values({ id: deliveryLineId, delivery_id: deliveryId, sales_order_line_id: orderLineId, product_variant_id: variantId, quantity_delivered: '10', notes: null, unit_of_measure_id: null }).execute();
    const returnLineId = randomUUID();
    await db.insertInto('sales_return_lines').values({ id: returnLineId, sales_return_id: returnId, delivery_line_id: deliveryLineId, product_variant_id: variantId, quantity_returned: '1', reason: null, notes: null, unit_of_measure_id: null }).execute();
    await db
      .insertInto('sales_credit_note_lines')
      .values({ id: randomUUID(), sales_credit_note_id: noteId, sales_return_line_id: returnLineId, product_variant_id: variantId, quantity: '1', unit_price_amount: '7000', unit_price_currency: 'EGP', unit_of_measure_id: null, net_amount: '7000' })
      .execute();
  });

  afterAll(async () => {
    await db.destroy();
  });

  it('open amounts: receipts first, then the return credit oldest invoice first', async () => {
    const rows = await register.invoices(db, { customerId: customer });
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(ids.old)).toMatchObject({ totalMinorUnits: '10000', paidMinorUnits: '4000', creditedMinorUnits: '6000', outstandingMinorUnits: '0' });
    expect(byId.get(ids.newer)).toMatchObject({ totalMinorUnits: '6000', paidMinorUnits: '0', creditedMinorUnits: '1000', outstandingMinorUnits: '5000' });
    expect(byId.get(ids.draft)).toMatchObject({ outstandingMinorUnits: '0' });
  });

  it('the return credit spreads the same whatever the filter shows', async () => {
    const [newer] = await register.invoices(db, { customerId: customer, q: (await db.selectFrom('sales_invoices').select('invoice_number').where('id', '=', ids.newer).executeTakeFirstOrThrow()).invoice_number });
    expect(newer).toMatchObject({ id: ids.newer, creditedMinorUnits: '1000', outstandingMinorUnits: '5000' });
  });

  it('a page carries the whole filtered result’s count and totals; "open only" filters on the open amount', async () => {
    const page = await register.invoicePage(db, { customerId: customer }, { limit: 2, offset: 0 });
    expect(page.items.map((r) => r.id)).toEqual([ids.otherBranch, ids.draft]); // newest first
    expect(page.total).toBe(4);
    expect(page.totals).toEqual([{ currency: 'EGP', count: 4, totalMinorUnits: String(10000 + 6000 + 500 + 2000), outstandingMinorUnits: String(5000 + 2000) }]);
    expect(page.statusCounts).toEqual({ all: 4, draft: 1, posted: 3, cancelled: 0, unpaid: 2 });
    const drafts = await register.invoicePage(db, { customerId: customer, status: 'draft' }, { limit: 1, offset: 0 });
    expect(drafts.total).toBe(1);
    expect(drafts.statusCounts.all).toBe(4); // the tabs count without the status filter
    const open = await register.invoicePage(db, { customerId: customer, openOnly: true, sort: 'outstanding_desc' }, { limit: 50, offset: 0 });
    expect(open.items.map((r) => r.id)).toEqual([ids.newer, ids.otherBranch]);
  });

  it('a branch-limited user sees only their branch; a rep only their own; a rep with no link nothing', async () => {
    const main = await mainBranchId(db);
    const mainOnly = await register.invoices(db, { customerId: customer, scope: { branchIds: [main], mainBranchId: main } });
    expect(mainOnly.map((r) => r.id).sort()).toEqual([ids.old, ids.newer, ids.draft].sort());
    const other = await register.invoicePage(db, { customerId: customer, scope: { branchIds: [otherBranch], mainBranchId: main } }, { limit: 50, offset: 0 });
    expect(other.items.map((r) => r.id)).toEqual([ids.otherBranch]);
    expect(other.total).toBe(1);
    const ownRep = await register.invoices(db, { customerId: customer, scope: { branchIds: null, mainBranchId: null, salesRepId: rep } });
    expect(ownRep).toHaveLength(4); // the customer is on the rep
    const otherRep = await register.invoices(db, { customerId: customer, scope: { branchIds: null, mainBranchId: null, salesRepId: randomUUID() } });
    expect(otherRep).toHaveLength(0);
    const noRep = await register.invoices(db, { customerId: customer, scope: { branchIds: null, mainBranchId: null, salesRepId: null } });
    expect(noRep).toHaveLength(0);
  });
});
