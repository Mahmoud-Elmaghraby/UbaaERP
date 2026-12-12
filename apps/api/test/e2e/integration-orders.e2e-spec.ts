import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import type { Kysely } from 'kysely';
import request from 'supertest';
import { createTenantKyselyClient, type TenantDatabase } from '../../src/database/tenant/kysely-client';
import { WebhookSenderService } from '../../src/modules/integrations/infrastructure/webhook-sender.service';
import { mustGetTestDatabaseUrl } from '../support/test-tenant';
import { createE2eApp } from './app';
import { authHeader, loginAs, type LoggedInSession } from './auth-helpers';
import { E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD } from './global-setup';
import { serializeModuleToggles } from './module-toggle-lock';

// Webhook secrets are stored encrypted (shared/crypto); a throwaway key for this run.
process.env.SECRETS_ENCRYPTION_KEY ??= randomBytes(32).toString('base64');

interface Received {
  headers: IncomingMessage['headers'];
  body: string;
}

/**
 * Storefront orders into the ERP (plan §4.3–4.5, step 9) over real HTTP: POST /integration/v1/sales-orders makes a
 * draft priced by the ERP (Idempotency-Key honoured), confirm / cancel write outbox events, the webhook listener
 * only queues deliveries (storefront orders only), and the sender posts them signed. A failing receiver never makes
 * the outbox retry: the outbox event is processed and the failure stays on the delivery row.
 */
describe('Integration API orders and webhooks (e2e)', () => {
  let app: INestApplication;
  let db: Kysely<TenantDatabase>;
  let owner: LoggedInSession;
  let server: Server;
  let receiverStatus = 200;
  const received: Received[] = [];
  const schema = () => process.env.TEST_E2E_TENANT_SCHEMA as string;
  const http = () => request(app.getHttpServer());
  const suffix = Date.now().toString().slice(-8);
  const ids = { product: randomUUID(), variant: randomUUID(), piece: randomUUID(), carton: randomUUID(), customer: randomUUID(), list: '' };

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        received.push({ headers: req.headers, body });
        res.statusCode = receiverStatus;
        res.end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    app = await createE2eApp();
    db = createTenantKyselyClient(mustGetTestDatabaseUrl(), schema());
    owner = await loginAs(app, schema(), E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD);

    await db.insertInto('units_of_measure').values([
      { id: ids.piece, name: `pc-${suffix}`, symbol: `pc${suffix}`, is_active: true, conversion_factor: '1' },
      { id: ids.carton, name: `ctn-${suffix}`, symbol: `ct${suffix}`, is_active: true, conversion_factor: '1' },
    ]).execute();
    await db.insertInto('products').values({
      id: ids.product, code: `IO-${suffix}`, name: `Order item ${suffix}`, unit_of_measure_id: ids.piece, tracking_type: 'none',
      is_active: true, track_variants: false, sale_price_amount: '1000', sale_price_currency: 'EGP',
    }).execute();
    await db.insertInto('product_variants').values({ id: ids.variant, product_id: ids.product, sku: `IOS-${suffix}`, is_active: true }).execute();
    await db.insertInto('product_units').values({ id: randomUUID(), product_id: ids.product, unit_of_measure_id: ids.carton, factor: '12' }).execute();
    ids.list = (await http().post('/price-lists').set(...authHeader(owner)).send({
      name: `Orders list ${suffix}`, currency: 'EGP',
      items: [
        { productId: ids.product, productVariantId: ids.variant, minQuantity: '0', priceAmountMinorUnits: '900' },
        { productId: ids.product, productVariantId: ids.variant, minQuantity: '24', priceAmountMinorUnits: '850' },
      ],
    }).expect(201)).body.id;
    await db.insertInto('customers').values({
      id: ids.customer, name: `Shop ${suffix}`, code: `SH-${suffix}`, customer_type: 'business', contact_person: null, email: null,
      phone: null, address: null, tax_number: null, withholding_tax_rule_id: null, default_currency: 'EGP', payment_terms_days: null,
      notes: null, is_active: true, is_system_default: false, custom_fields: '{}', opening_balance_currency: null, opening_balance_date: null,
      price_list_id: ids.list,
    }).execute();
  });

  afterAll(async () => {
    await db.destroy();
    await app.close();
    await new Promise((resolve) => server.close(resolve));
  });

  serializeModuleToggles(() => db, ['storefront']);

  async function storefrontOn(): Promise<void> {
    await db
      .insertInto('tenant_feature_toggles')
      .values({ feature_key: 'storefront', enabled: true })
      .onConflict((oc) => oc.column('feature_key').doUpdateSet({ enabled: true }))
      .execute();
    owner = await loginAs(app, schema(), E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD);
  }

  async function newKey(scopes: string[]): Promise<string> {
    return (await http().post('/integrations/keys').set(...authHeader(owner)).send({ name: `k ${suffix}`, scopes }).expect(201)).body.key;
  }

  async function mainBranch(): Promise<string> {
    return (await db.selectFrom('branches').select('id').where('is_active', '=', true).orderBy('is_main', 'desc').executeTakeFirstOrThrow()).id;
  }

  async function waitForOutbox(eventType: string, entityId: string): Promise<{ id: string; status: string; attempts: number }> {
    for (let i = 0; i < 60; i += 1) {
      const rows = await db.selectFrom('outbox_events').select(['id', 'status', 'attempts', 'payload']).where('event_type', '=', eventType).execute();
      const mine = rows.find((r) => (r.payload as { entityId?: string }).entityId === entityId);
      if (mine && mine.status === 'processed') return mine;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error(`${eventType} of ${entityId} was not processed`);
  }

  const order = (key: string, idem: string, body: Record<string, unknown>) =>
    http().post('/integration/v1/sales-orders').set('Authorization', `Bearer ${key}`).set('Idempotency-Key', idem).send(body);

  it('creates a draft priced by the ERP, once per Idempotency-Key', async () => {
    await storefrontOn();
    const key = await newKey(['orders:write', 'orders:read']);
    const branchId = await mainBranch();
    const body = {
      customerId: ids.customer, branchId, externalRef: `SF-${suffix}-1`,
      lines: [
        { productVariantId: ids.variant, unitOfMeasureId: ids.carton, quantity: 2, notes: null }, // 24 base → 8.50 × 12
        { productVariantId: ids.variant, unitOfMeasureId: null, quantity: 3, notes: 'loose' }, // 9.00
      ],
    };
    const idem = randomUUID();
    const first = await order(key, idem, body).expect(201);
    expect(first.body).toMatchObject({ externalRef: `SF-${suffix}-1`, status: 'draft', invoiced: false, total: { amountMinorUnits: String(2 * 10200 + 3 * 900), currency: 'EGP' } });
    const audit = await db.selectFrom('audit_logs').select(['user_id', 'metadata']).where('entity_id', '=', first.body.id).where('action', '=', 'created').executeTakeFirstOrThrow();
    expect(audit).toMatchObject({ user_id: null, metadata: { via: 'integration', externalRef: `SF-${suffix}-1` } });
    const again = await order(key, idem, body).expect(200);
    expect(again.body.id).toBe(first.body.id);
    expect(await db.selectFrom('sales_orders').select('id').where('external_ref', '=', `SF-${suffix}-1`).execute()).toHaveLength(1);
    const stored = await db.selectFrom('sales_order_lines').select(['unit_price_amount']).where('sales_order_id', '=', first.body.id).orderBy('unit_price_amount', 'desc').execute();
    expect(stored.map((l) => l.unit_price_amount)).toEqual(['10200', '900']);

    // Same storefront number under another key: refused, never a second order.
    await order(key, randomUUID(), body).expect(422);
    await order(key, '', body).expect(400);
    await http().get(`/integration/v1/sales-orders/${first.body.id}`).set('Authorization', `Bearer ${key}`).expect(200);
    const readOnly = await newKey(['orders:read']);
    await order(readOnly, randomUUID(), { ...body, externalRef: `SF-${suffix}-x` }).expect(403);
    await order(key, randomUUID(), { ...body, externalRef: `SF-${suffix}-2`, customerId: randomUUID() }).expect(404);
  });

  it('queues and signs webhooks for storefront orders only; a failing receiver stays off the outbox', async () => {
    await storefrontOn();
    const key = await newKey(['orders:write']);
    const branchId = await mainBranch();
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
    const sub = await http().post('/integrations/webhooks').set(...authHeader(owner)).send({ url, eventTypes: [] }).expect(201);
    const secret = sub.body.secret as string;
    expect(secret.length).toBeGreaterThanOrEqual(24);
    const listed = await http().get('/integrations/webhooks').set(...authHeader(owner)).expect(200);
    expect(JSON.stringify(listed.body)).not.toContain(secret);

    const placed = await order(key, randomUUID(), {
      customerId: ids.customer, branchId, externalRef: `SF-${suffix}-3`,
      lines: [{ productVariantId: ids.variant, unitOfMeasureId: null, quantity: 1, notes: null }],
    }).expect(201);
    // A manual order of the same customer: confirmed too, never sent.
    const manual = await http().post('/sales-orders').set(...authHeader(owner)).send({
      customerId: ids.customer, branchId,
      lines: [{ productVariantId: ids.variant, quantity: 1, unitPrice: { amountMinorUnits: '1000', currency: 'EGP' } }],
    }).expect(201);

    receiverStatus = 500;
    await http().post(`/sales-orders/${placed.body.id}/confirm`).set(...authHeader(owner)).send({}).expect(201);
    await http().post(`/sales-orders/${manual.body.id}/confirm`).set(...authHeader(owner)).send({}).expect(201);
    const confirmedEvent = await waitForOutbox('sales.sales_order.confirmed', placed.body.id);
    await waitForOutbox('sales.sales_order.confirmed', manual.body.id);

    const deliveries = await db.selectFrom('webhook_deliveries').selectAll().where('subscription_id', '=', sub.body.id).execute();
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({ outbox_event_id: confirmedEvent.id, event_type: 'sales.sales_order.confirmed', status: 'pending', attempts: 0 });

    const sender = app.get(WebhookSenderService);
    await sender.sendDue(db);
    const failed = await db.selectFrom('webhook_deliveries').selectAll().where('id', '=', deliveries[0]!.id).executeTakeFirstOrThrow();
    expect(failed).toMatchObject({ status: 'pending', attempts: 1, last_status_code: 500 });
    expect(failed.next_attempt_at.getTime()).toBeGreaterThan(Date.now());
    // The outbox never saw the failure: processed on its first run, no retry of any listener (Accounting's included).
    const outboxRow = await db.selectFrom('outbox_events').select(['status', 'attempts']).where('id', '=', confirmedEvent.id).executeTakeFirstOrThrow();
    expect(outboxRow).toEqual({ status: 'processed', attempts: 0 });

    receiverStatus = 200;
    const retried = await http().post(`/integrations/webhooks/deliveries/${deliveries[0]!.id}/retry`).set(...authHeader(owner)).expect(201);
    expect(retried.body).toMatchObject({ status: 'delivered', attempts: 2, lastStatusCode: 200, orderNumber: placed.body.number });
    const attempts = await db.selectFrom('webhook_delivery_attempts').select('status_code').where('delivery_id', '=', deliveries[0]!.id).orderBy('attempted_at').execute();
    expect(attempts.map((a) => a.status_code)).toEqual([500, 200]);

    const last = received[received.length - 1]!;
    const signature = String(last.headers['x-ubaa-signature']);
    const [, t, v1] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(signature) ?? [];
    expect(v1).toBe(createHmac('sha256', secret).update(`${t}.${last.body}`).digest('hex'));
    expect(JSON.parse(last.body)).toMatchObject({
      eventId: confirmedEvent.id,
      type: 'sales.sales_order.confirmed',
      salesOrder: { id: placed.body.id, externalRef: `SF-${suffix}-3`, status: 'confirmed', invoiced: false },
    });

    // Cancelled: queued, and sent by the next due run.
    await http().post(`/sales-orders/${placed.body.id}/cancel`).set(...authHeader(owner)).send({}).expect(201);
    await waitForOutbox('sales.sales_order.cancelled', placed.body.id);
    await sender.sendDue(db);
    expect(JSON.parse(received[received.length - 1]!.body)).toMatchObject({ type: 'sales.sales_order.cancelled', salesOrder: { status: 'cancelled' } });

    await http().delete(`/integrations/webhooks/${sub.body.id}`).set(...authHeader(owner)).expect(204);
  });

  it("gives an order's posted invoices, and an invoice's print data to its own customer only", async () => {
    await storefrontOn();
    const key = await newKey(['orders:write', 'orders:read', 'statements:read']);
    const read = (path: string) => http().get(`/integration/v1/${path}`).set('Authorization', `Bearer ${key}`);
    const placed = await order(key, randomUUID(), {
      customerId: ids.customer, branchId: await mainBranch(), externalRef: `SF-${suffix}-inv`,
      lines: [{ productVariantId: ids.variant, unitOfMeasureId: null, quantity: 4, notes: null }],
    }).expect(201);
    await read(`sales-orders/${placed.body.id}/invoices`).expect(200, []);

    await http().post(`/sales-orders/${placed.body.id}/confirm`).set(...authHeader(owner)).send({}).expect(201);
    const lines = (await http().get(`/sales-orders/${placed.body.id}`).set(...authHeader(owner)).expect(200)).body.lines as { id: string }[];
    const invoiceId = (
      await http()
        .post('/sales-invoices')
        .set(...authHeader(owner))
        .send({ salesOrderId: placed.body.id, lines: [{ salesOrderLineId: lines[0]!.id, quantityInvoiced: 4 }] })
        .expect(201)
    ).body.id as string;
    // A draft invoice is not the customer's yet.
    await read(`sales-orders/${placed.body.id}/invoices`).expect(200, []);
    await read(`customers/${ids.customer}/invoices/${invoiceId}/print`).expect(404);

    await http().post(`/sales-invoices/${invoiceId}/post`).set(...authHeader(owner)).expect(201);
    const invoices = await read(`sales-orders/${placed.body.id}/invoices`).expect(200);
    expect(invoices.body).toEqual([
      expect.objectContaining({ id: invoiceId, total: { amountMinorUnits: String(4 * 900), currency: 'EGP' }, outstanding: { amountMinorUnits: String(4 * 900), currency: 'EGP' } }),
    ]);
    const print = await read(`customers/${ids.customer}/invoices/${invoiceId}/print`).expect(200);
    expect(print.body.document).toMatchObject({ documentType: 'sales_invoice', number: invoices.body[0].number });

    // Another customer, an unknown order, or a key without the scope: nothing.
    await read(`customers/${randomUUID()}/invoices/${invoiceId}/print`).expect(404);
    await read(`sales-orders/${randomUUID()}/invoices`).expect(404);
    const ordersOnly = await newKey(['orders:read']);
    await http().get(`/integration/v1/customers/${ids.customer}/invoices/${invoiceId}/print`).set('Authorization', `Bearer ${ordersOnly}`).expect(403);
  });
});
