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
 * Damaged / expired customer returns (gap #88, migration 0154): each sales return line says the goods' condition —
 * sellable goods go back to stock, damaged / expired ones to the warehouse's «تالف ومنتهي» location or straight to a
 * write-off (Dr loss / Cr Inventory) — and a purchase return can send the damaged goods back to the supplier.
 */
describe('Damaged and expired returns (e2e)', () => {
  let app: INestApplication;
  let owner: LoggedInSession;
  let db: Kysely<TenantDatabase>;
  const schema = () => process.env.TEST_E2E_TENANT_SCHEMA as string;
  const egp = (minor: string) => ({ amountMinorUnits: minor, currency: 'EGP' });
  const toggleKeys = ['purchases.purchase_orders', 'purchases.goods_receipts', 'sales.sales_orders', 'sales.deliveries'];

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
    owner = await loginAs(app, schema(), E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD);
  });

  async function setToggle(key: string, enabled: boolean): Promise<void> {
    await db
      .insertInto('tenant_feature_toggles')
      .values({ feature_key: key, enabled })
      .onConflict((oc) => oc.column('feature_key').doUpdateSet({ enabled }))
      .execute();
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

  /** On hand per location code (DEFAULT / DAMAGED) of one item in one warehouse. */
  async function onHandByLocation(variantId: string, warehouseId: string): Promise<Record<string, number>> {
    const rows = await db
      .selectFrom('stock_levels as s')
      .innerJoin('warehouse_locations as l', 'l.id', 's.location_id')
      .select(['l.code', 's.quantity_on_hand'])
      .where('s.product_variant_id', '=', variantId)
      .where('l.warehouse_id', '=', warehouseId)
      .execute();
    return Object.fromEntries(rows.map((row) => [row.code, Number(row.quantity_on_hand)]));
  }

  it('sellable back to stock, damaged to the damaged location, expired written off; then the damaged goods go back to the supplier', async () => {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const s = Date.now().toString().slice(-6);
    await setToggle('purchases.purchase_orders', false);
    await setToggle('purchases.goods_receipts', false);
    await setToggle('sales.sales_orders', false);
    await setToggle('sales.deliveries', false);

    const supplier = await request(server).post('/suppliers').set(...auth).send({ name: `مورد تالف ${s}`, defaultCurrency: 'EGP' }).expect(201);
    const customer = await request(server).post('/customers').set(...auth).send({ name: `عميل تالف ${s}`, defaultCurrency: 'EGP' }).expect(201);
    const product = await request(server).post('/products').set(...auth).send({ code: `DG-${s}`, name: `شيكولاتة ${s}` }).expect(201);
    const variantId = product.body.variants[0].id as string;
    const warehouse = await request(server).post('/warehouses').set(...auth).send({ code: `DGW-${s}`, name: `مخزن تالف ${s}` }).expect(201);
    const warehouseId = warehouse.body.id as string;

    // 10 bought at 10.00, 6 sold.
    const purchase = await request(server)
      .post('/purchase-invoices')
      .set(...auth)
      .send({ supplierId: supplier.body.id, warehouseId, invoiceDate: '2026-11-01', directLines: [{ productVariantId: variantId, quantityInvoiced: 10, unitPrice: egp('1000'), taxRuleIds: [] }] })
      .expect(201);
    await request(server).post(`/purchase-invoices/${purchase.body.id}/post`).set(...auth).expect(201);
    const receipt = await db.selectFrom('goods_receipts').select('id').where('source_purchase_invoice_id', '=', purchase.body.id).executeTakeFirstOrThrow();
    await waitForProcessed('purchases.goods_receipt.confirmed', receipt.id);

    const sale = await request(server)
      .post('/sales-invoices')
      .set(...auth)
      .send({ customerId: customer.body.id, warehouseId, invoiceDate: '2026-11-02', directLines: [{ productVariantId: variantId, quantity: 6, unitPrice: egp('2000') }] });
    expect({ status: sale.status, body: sale.status === 201 ? null : sale.body }).toEqual({ status: 201, body: null });
    await request(server).post(`/sales-invoices/${sale.body.id}/post`).set(...auth).expect(201);
    const delivery = await db
      .selectFrom('deliveries as d')
      .innerJoin('delivery_lines as l', 'l.delivery_id', 'd.id')
      .select(['d.id as delivery_id', 'l.id as line_id'])
      .where('d.source_sales_invoice_id', '=', sale.body.id)
      .executeTakeFirstOrThrow();
    await waitForProcessed('sales.delivery.confirmed', delivery.delivery_id);
    expect(await onHandByLocation(variantId, warehouseId)).toEqual({ DEFAULT: 4 });

    // Sellable goods can't be written off.
    const invalid = await request(server)
      .post('/sales-returns')
      .set(...auth)
      .send({ deliveryId: delivery.delivery_id, lines: [{ deliveryLineId: delivery.line_id, quantityReturned: 1, condition: 'sellable', disposition: 'write_off' }] })
      .expect(422);
    expect(invalid.body.code).toBe('SALES_RETURN.INVALID_DISPOSITION');

    // One return, three ways: 1 sellable, 2 damaged (kept apart), 1 expired written off.
    const back = async (quantity: number, condition: string, disposition?: string) => {
      const created = await request(server)
        .post('/sales-returns')
        .set(...auth)
        .send({ deliveryId: delivery.delivery_id, returnDate: '2026-11-03', lines: [{ deliveryLineId: delivery.line_id, quantityReturned: quantity, condition, ...(disposition ? { disposition } : {}) }] });
      expect({ status: created.status, body: created.status === 201 ? null : created.body }).toEqual({ status: 201, body: null });
      const confirmed = await request(server).post(`/sales-returns/${created.body.id}/confirm`).set(...auth);
      expect({ status: confirmed.status, body: confirmed.status === 201 ? null : confirmed.body }).toEqual({ status: 201, body: null });
      await waitForProcessed('sales.sales_return.confirmed', created.body.id);
      return created.body;
    };
    const sellable = await back(1, 'sellable');
    expect(sellable.lines[0]).toMatchObject({ condition: 'sellable', disposition: 'restock' });
    const damaged = await back(2, 'damaged');
    expect(damaged.lines[0]).toMatchObject({ condition: 'damaged', disposition: 'quarantine' });
    const expired = await back(1, 'expired', 'write_off');

    // 4 + 1 sellable; 2 kept in «تالف ومنتهي»; the written-off one came in and went straight out.
    expect(await onHandByLocation(variantId, warehouseId)).toEqual({ DEFAULT: 5, DAMAGED: 2 });
    const location = await db.selectFrom('warehouse_locations').select('name').where('warehouse_id', '=', warehouseId).where('code', '=', 'DAMAGED').executeTakeFirstOrThrow();
    expect(location.name).toBe('تالف ومنتهي');

    // The write-off: 10.00 to the loss account, out of inventory.
    await waitForProcessed('inventory.valuation.posted', expired.id);
    const entry = await db
      .selectFrom('journal_entries as e')
      .innerJoin('journal_entry_lines as l', 'l.journal_entry_id', 'e.id')
      .select(['l.debit_amount', 'l.credit_amount'])
      .where('e.source_reference_type', '=', 'inventory_sales_return')
      .where('e.source_reference_id', '=', expired.id)
      .execute();
    expect(entry.map((l) => l.debit_amount).sort()).toEqual(['0', '1000']);
    expect(entry.map((l) => l.credit_amount).sort()).toEqual(['0', '1000']);

    // A purchase return from the damaged location sends the 2 back to the supplier; sellable stock is untouched.
    await setToggle('purchases.purchase_orders', false);
    const toSupplier = await request(server)
      .post('/purchase-returns')
      .set(...auth)
      .send({ supplierId: supplier.body.id, warehouseId, sourceLocation: 'damaged', lines: [{ productVariantId: variantId, quantity: 2, reason: 'منتهي' }] })
      .expect(201);
    expect(toSupplier.body.sourceLocation).toBe('damaged');
    // More than the damaged location holds is refused.
    const tooMuch = await request(server)
      .post('/purchase-returns')
      .set(...auth)
      .send({ supplierId: supplier.body.id, warehouseId, sourceLocation: 'damaged', lines: [{ productVariantId: variantId, quantity: 3 }] })
      .expect(201);
    const refused = await request(server).post(`/purchase-returns/${tooMuch.body.id}/confirm`).set(...auth).expect(422);
    expect(refused.body.code).toBe('PURCHASE_RETURN.INSUFFICIENT_STOCK');
    await request(server).delete(`/purchase-returns/${tooMuch.body.id}`).set(...auth).expect(204);

    const confirmed = await request(server).post(`/purchase-returns/${toSupplier.body.id}/confirm`).set(...auth);
    expect({ status: confirmed.status, body: confirmed.status === 201 ? null : confirmed.body }).toEqual({ status: 201, body: null });
    await waitForProcessed('purchases.purchase_return.confirmed', toSupplier.body.id);
    expect(await onHandByLocation(variantId, warehouseId)).toEqual({ DEFAULT: 5, DAMAGED: 0 });
  }, 120_000);
});
