import { randomUUID } from 'node:crypto';
import type { Kysely } from 'kysely';
import { Money } from '@erp-platform/shared-kernel';
import type { TenantDatabase } from '../../src/database/tenant/kysely-client';
import { calculateSalesInvoiceTotals } from '../../src/modules/sales/domain/sales-invoice.entity';
import { parseSnapshot } from '../../src/shared/taxes/line-tax-snapshot';
import { documentTotalMismatches } from '../../src/shared/integrity/document-totals-check';
import { openIntegrationDb, uniqueSuffix } from './tenant-db';

/**
 * Gap #82 (migration 0148): a document's stored totals are kept by Postgres from its lines — every insert, update
 * and delete, single or bulk — and equal what the domain computes (documentTotals: net + table + VAT − withholding).
 */
describe('Stored document totals (integration, real Postgres)', () => {
  let db: Kysely<TenantDatabase>;
  let variantId: string;
  let orderId: string;
  let orderLineId: string;

  const tax = (kind: string, amount: number) => ({
    taxRuleId: randomUUID(), name: kind, kind, rate: '14', etaType: null, etaSubtype: null, baseMinorUnits: '0', amountMinorUnits: String(amount),
  });

  async function invoice(): Promise<string> {
    const id = randomUUID();
    await db
      .insertInto('sales_invoices')
      .values({ id, invoice_number: `INV-${uniqueSuffix()}`, sales_order_id: orderId, status: 'draft', invoice_date: '2026-11-28', due_date: null, notes: null, custom_fields: '{}', sales_channel_id: null, external_reference: null, branch_id: null })
      .execute();
    return id;
  }

  function line(invoiceId: string, net: number | null, taxes: object[], price = 1000, quantity = '1') {
    return {
      id: randomUUID(), sales_invoice_id: invoiceId, sales_order_line_id: orderLineId, product_variant_id: variantId, quantity_invoiced: quantity,
      unit_price_amount: String(price), unit_price_currency: 'EGP', notes: null, unit_of_measure_id: null, net_amount: net === null ? null : String(net), taxes: JSON.stringify(taxes),
    };
  }

  async function totals(id: string) {
    return db.selectFrom('sales_invoices').select(['total_currency', 'net_total', 'table_tax_total', 'vat_total', 'withholding_total', 'grand_total']).where('id', '=', id).executeTakeFirstOrThrow();
  }

  /** What the domain says, from the same stored lines. */
  async function domainTotal(id: string): Promise<string> {
    const rows = await db.selectFrom('sales_invoice_lines').selectAll().where('sales_invoice_id', '=', id).execute();
    const lines = rows.map((r) => ({
      netAmount: r.net_amount !== null ? Money.fromMinorUnits(BigInt(r.net_amount), r.unit_price_currency) : Money.fromMinorUnits(BigInt(r.unit_price_amount), r.unit_price_currency).multiplyByQuantity(Number(r.quantity_invoiced)),
      taxes: parseSnapshot(r.taxes),
    }));
    return calculateSalesInvoiceTotals(lines).totalAmount.toMinorUnits().toString();
  }

  beforeAll(async () => {
    db = openIntegrationDb();
    const suffix = uniqueSuffix();
    const unitId = randomUUID();
    await db.insertInto('units_of_measure').values({ id: unitId, name: `u-${suffix}`, symbol: `u${suffix}`, is_active: true, conversion_factor: '1' }).execute();
    const productId = randomUUID();
    await db.insertInto('products').values({ id: productId, code: `T-${suffix}`, name: `T ${suffix}`, unit_of_measure_id: unitId, tracking_type: 'none', item_type: 'stock', is_active: true, track_variants: false }).execute();
    variantId = randomUUID();
    await db.insertInto('product_variants').values({ id: variantId, product_id: productId, sku: `T-${suffix}`, is_active: true }).execute();
    const customerId = randomUUID();
    await db
      .insertInto('customers')
      .values({ id: customerId, name: `C ${suffix}`, code: `C-${suffix}`, customer_type: 'business', contact_person: null, email: null, phone: null, address: null, tax_number: null, withholding_tax_rule_id: null, default_currency: 'EGP', payment_terms_days: null, notes: null, is_active: true, is_system_default: false, custom_fields: '{}', opening_balance_currency: null, opening_balance_date: null })
      .execute();
    orderId = randomUUID();
    await db
      .insertInto('sales_orders')
      .values({ id: orderId, so_number: `SO-${suffix}`, customer_id: customerId, source_quotation_id: null, status: 'confirmed', currency: 'EGP', discount_type: null, discount_percentage: null, discount_fixed_amount: null, notes: null, custom_fields: '{}', branch_id: null })
      .execute();
    orderLineId = randomUUID();
    await db
      .insertInto('sales_order_lines')
      .values({ id: orderLineId, sales_order_id: orderId, product_variant_id: variantId, quantity: '100', unit_price_amount: '1000', unit_price_currency: 'EGP', discount_type: null, discount_percentage: null, discount_fixed_amount: null, notes: null, unit_of_measure_id: null })
      .execute();
  });

  afterAll(async () => {
    await db.destroy();
  });

  it('a document with no lines has no totals', async () => {
    const id = await invoice();
    expect((await totals(id)).grand_total).toBeNull();
  });

  it('lines inserted in one statement give net + table + VAT − withholding, equal to the domain', async () => {
    const id = await invoice();
    await db
      .insertInto('sales_invoice_lines')
      .values([
        line(id, 10000, [tax('vat', 1400), tax('withholding', 100)]),
        line(id, 5000, [tax('table', 250), tax('vat', 735)]),
        line(id, null, [], 333, '3'), // before migration 0092: price × quantity
      ])
      .execute();
    const t = await totals(id);
    expect(t).toMatchObject({ total_currency: 'EGP', net_total: '15999', table_tax_total: '250', vat_total: '2135', withholding_total: '100' });
    expect(t.grand_total).toBe(String(15999 + 250 + 2135 - 100));
    expect(t.grand_total).toBe(await domainTotal(id));
  });

  it('follows every edit and deletion of lines', async () => {
    const id = await invoice();
    const first = line(id, 10000, [tax('vat', 1400)]);
    await db.insertInto('sales_invoice_lines').values([first, line(id, 2000, [])]).execute();
    await db.updateTable('sales_invoice_lines').set({ net_amount: '20000', taxes: JSON.stringify([tax('vat', 2800)]) }).where('id', '=', first.id).execute();
    expect((await totals(id)).grand_total).toBe('24800');
    expect((await totals(id)).grand_total).toBe(await domainTotal(id));
    await db.deleteFrom('sales_invoice_lines').where('id', '=', first.id).execute();
    expect((await totals(id)).grand_total).toBe('2000');
    await db.deleteFrom('sales_invoice_lines').where('sales_invoice_id', '=', id).execute();
    expect((await totals(id)).grand_total).toBeNull();
  });

  it('the integrity check lists a document whose stored total was changed behind the triggers’ back', async () => {
    const id = await invoice();
    await db.insertInto('sales_invoice_lines').values([line(id, 7000, [tax('vat', 980)])]).execute();
    expect((await documentTotalMismatches(db)).some((m) => m.documentId === id)).toBe(false);
    await db.updateTable('sales_invoices').set({ grand_total: '1' }).where('id', '=', id).execute();
    const found = (await documentTotalMismatches(db)).find((m) => m.documentId === id);
    expect(found).toMatchObject({ documentType: 'sales_invoice', storedMinorUnits: '1', expectedMinorUnits: '7980' });
    expect(found?.number).toMatch(/^INV-/);
    await db.updateTable('sales_invoices').set({ grand_total: '7980' }).where('id', '=', id).execute();
  });
});
