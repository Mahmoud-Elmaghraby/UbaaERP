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
 * Gap #94: a receipt is allocated against what the customer still owes on the invoice — total − paid − financial
 * credit notes − what returns took off it — the same «outstanding» the invoice register shows.
 */
describe('Receipt allocation net of credit notes (e2e)', () => {
  let app: INestApplication;
  let owner: LoggedInSession;
  let db: Kysely<TenantDatabase>;
  const schema = () => process.env.TEST_E2E_TENANT_SCHEMA as string;
  const egp = (minor: string) => ({ amountMinorUnits: minor, currency: 'EGP' });
  const toggleKeys = ['sales.sales_orders', 'sales.deliveries', 'purchases.purchase_orders', 'purchases.goods_receipts'];
  const status = (code: number) => (r: request.Response) => {
    if (r.status !== code) throw new Error(`expected ${code}, got ${r.status}: ${JSON.stringify(r.body)}`);
  };

  beforeAll(async () => {
    app = await createE2eApp();
    db = createTenantKyselyClient(mustGetTestDatabaseUrl(), schema());
  });

  afterAll(async () => {
    await db.destroy();
    await app.close();
  });

  serializeModuleToggles(() => db, toggleKeys);
  beforeEach(async () => {
    for (const key of toggleKeys) {
      await db
        .insertInto('tenant_feature_toggles')
        .values({ feature_key: key, enabled: false })
        .onConflict((oc) => oc.column('feature_key').doUpdateSet({ enabled: false }))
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

  it('refuses a receipt above what returns and credit notes left, and takes the rest', async () => {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const s = Date.now().toString(36);

    const supplier = (await request(server).post('/suppliers').set(...auth).send({ name: `مورد ${s}`, defaultCurrency: 'EGP' }).expect(status(201))).body.id as string;
    const customer = (await request(server).post('/customers').set(...auth).send({ name: `عميل ${s}`, defaultCurrency: 'EGP' }).expect(status(201))).body.id as string;
    const product = (await request(server).post('/products').set(...auth).send({ code: `RA-${s}`, name: `صنف ${s}` }).expect(status(201))).body;
    const variantId = product.variants[0].id as string;
    const warehouseId = (await request(server).post('/warehouses').set(...auth).send({ code: `RAW-${s}`, name: `مخزن ${s}` }).expect(status(201))).body.id as string;
    const purchase = await request(server)
      .post('/purchase-invoices')
      .set(...auth)
      .send({ supplierId: supplier, warehouseId, directLines: [{ productVariantId: variantId, quantityInvoiced: 5, unitPrice: egp('10000'), taxRuleIds: [] }] })
      .expect(status(201));
    await request(server).post(`/purchase-invoices/${purchase.body.id}/post`).set(...auth).expect(status(201));
    const receipt = await db.selectFrom('goods_receipts').select('id').where('source_purchase_invoice_id', '=', purchase.body.id).executeTakeFirstOrThrow();
    await waitForProcessed('purchases.goods_receipt.confirmed', receipt.id);

    // An invoice of 2 × 500.00 = 1,000.00 …
    const sale = await request(server)
      .post('/sales-invoices')
      .set(...auth)
      .send({ customerId: customer, warehouseId, directLines: [{ productVariantId: variantId, quantity: 2, unitPrice: egp('50000'), taxRuleIds: [] }] })
      .expect(status(201));
    const invoiceId = sale.body.id as string;
    await request(server).post(`/sales-invoices/${invoiceId}/post`).set(...auth).expect(status(201));

    // … one unit returned (a credit note of 500.00) …
    const delivery = await db
      .selectFrom('deliveries as d')
      .innerJoin('delivery_lines as l', 'l.delivery_id', 'd.id')
      .select(['d.id as delivery_id', 'l.id as line_id'])
      .where('d.source_sales_invoice_id', '=', invoiceId)
      .executeTakeFirstOrThrow();
    await waitForProcessed('sales.delivery.confirmed', delivery.delivery_id);
    const back = await request(server)
      .post('/sales-returns')
      .set(...auth)
      .send({ deliveryId: delivery.delivery_id, lines: [{ deliveryLineId: delivery.line_id, quantityReturned: 1, condition: 'sellable' }] })
      .expect(status(201));
    await request(server).post(`/sales-returns/${back.body.id}/confirm`).set(...auth).expect(status(201));

    // … and a financial credit note of 100.00 on it: 400.00 still owed.
    const note = await request(server)
      .post('/financial-credit-notes')
      .set(...auth)
      .send({ customerId: customer, reason: 'discount', salesInvoiceId: invoiceId, lines: [{ description: 'خصم', amount: egp('10000'), taxRuleIds: [] }] })
      .expect(status(201));
    await request(server).post(`/financial-credit-notes/${note.body.id}/post`).set(...auth).expect(status(201));

    const cash = (
      await request(server)
        .post('/treasuries')
        .set(...auth)
        .send({ code: `RAT-${s}`, name: `خزينة ${s}`, kind: 'cash', currency: 'EGP' })
        .expect(status(201))
    ).body.id as string;

    // 500.00 is more than the 400.00 still owed.
    const tooMuch = await request(server)
      .post('/payments-received')
      .set(...auth)
      .send({ customerId: customer, amount: egp('50000'), paymentMethod: 'cash', treasuryId: cash, allocations: [{ salesInvoiceId: invoiceId, allocatedAmount: egp('50000') }] })
      .expect(422);
    expect(tooMuch.body.code).toBe('PAYMENT.ALLOCATION_EXCEEDS_OUTSTANDING');
    expect(tooMuch.body.message).toContain('المتبقي المستحق 400.00');
    expect(tooMuch.body.message).toContain('مرتجعات 500.00');

    // 400.00 settles it.
    const paid = await request(server)
      .post('/payments-received')
      .set(...auth)
      .send({ customerId: customer, amount: egp('40000'), paymentMethod: 'cash', treasuryId: cash, allocations: [{ salesInvoiceId: invoiceId, allocatedAmount: egp('40000') }] })
      .expect(status(201));
    await request(server).post(`/payments-received/${paid.body.id}/post`).set(...auth).expect(status(201));

    const register = (await request(server).get('/sales-invoices/register').query({ customerId: customer }).set(...auth).expect(200)).body as { id: string; outstandingMinorUnits: string }[];
    expect(register.find((r) => r.id === invoiceId)?.outstandingMinorUnits).toBe('0');
  });
});
