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
 * Customer credit (W1, docs/handover/10-simulation-report.md): the exposure counts confirmed orders not invoiced yet;
 * 'block' refuses a clerk and asks a user with the override right for a reason (kept in the audit log); invoices past
 * their due date warn or block per the tenant's setting.
 */
describe('Customer credit limit and overdue invoices (e2e)', () => {
  let app: INestApplication;
  let owner: LoggedInSession;
  let clerk: LoggedInSession;
  let db: Kysely<TenantDatabase>;
  let clerkEmail = '';
  const schema = () => process.env.TEST_E2E_TENANT_SCHEMA as string;
  const egp = (minor: string) => ({ amountMinorUnits: minor, currency: 'EGP' });
  const status = (code: number) => (r: request.Response) => {
    if (r.status !== code) throw new Error(`expected ${code}, got ${r.status}: ${JSON.stringify(r.body)}`);
  };
  const SETTINGS = ['sales.creditLimitMode', 'sales.overdueInvoiceMode', 'sales.overdueGraceDays'];

  beforeAll(async () => {
    app = await createE2eApp();
    owner = await loginAs(app, schema(), E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD);
    db = createTenantKyselyClient(mustGetTestDatabaseUrl(), schema());
    const s = Date.now().toString().slice(-7);
    const server = app.getHttpServer();
    const role = (
      await request(server)
        .post('/roles')
        .set(...authHeader(owner))
        .send({ name: `credit clerk ${s}`, permissionKeys: ['sales.view', 'sales.view_all', 'sales.create', 'sales.orders.confirm', 'sales.invoices.post'] })
        .expect(status(201))
    ).body.id as string;
    const email = `credit-clerk-${s}@e2e.test`;
    clerkEmail = email;
    await request(server)
      .post('/users')
      .set(...authHeader(owner))
      .send({ email, password: 'Password12345', fullName: `clerk ${s}`, roleId: role })
      .expect(status(201));
    clerk = await loginAs(app, schema(), email, 'Password12345');
  });

  // Sales orders must be on (other files switch them off): hold the shared module-toggle lock while each test runs.
  serializeModuleToggles(() => db, ['sales.sales_orders']);
  beforeEach(async () => {
    await db
      .insertInto('tenant_feature_toggles')
      .values({ feature_key: 'sales.sales_orders', enabled: true })
      .onConflict((oc) => oc.column('feature_key').doUpdateSet({ enabled: true }))
      .execute();
    owner = await loginAs(app, schema(), E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD);
    clerk = await loginAs(app, schema(), clerkEmail, 'Password12345');
  });

  afterAll(async () => {
    await request(app.getHttpServer())
      .patch('/app-settings')
      .set(...authHeader(owner))
      .send(Object.fromEntries(SETTINGS.map((key) => [key, { reset: true }])));
    await db.destroy();
    await app.close();
  });

  async function setup() {
    const server = app.getHttpServer();
    const s = `${Date.now().toString().slice(-6)}${Math.floor(Math.random() * 1000)}`;
    const product = (await request(server).post('/products').set(...authHeader(owner)).send({ code: `CR-${s}`, name: `صنف ائتمان ${s}` }).expect(status(201))).body;
    const customer = async (limit: string | null) =>
      (
        await request(server)
          .post('/customers')
          .set(...authHeader(owner))
          .send({ name: `عميل ائتمان ${s} ${limit ?? 'x'}`, defaultCurrency: 'EGP', creditLimitMinorUnits: limit })
          .expect(status(201))
      ).body.id as string;
    const order = async (customerId: string, quantity: number) =>
      (
        await request(server)
          .post('/sales-orders')
          .set(...authHeader(owner))
          .send({ customerId, lines: [{ productVariantId: product.variants[0].id as string, quantity, unitPrice: egp('2000') }] })
          .expect(status(201))
      ).body as { id: string; lines: { id: string }[] };
    return { server, customer, order };
  }

  it('counts confirmed orders not invoiced; blocks a clerk; asks the override holder for a reason and audits it', async () => {
    const { server, customer, order } = await setup();
    await request(server).patch('/app-settings').set(...authHeader(owner)).send({ 'sales.creditLimitMode': 'block', 'sales.overdueInvoiceMode': 'off' }).expect(status(200));
    const shop = await customer('100000'); // 1,000.00 EGP

    // 600 on order: within the limit, and it now counts as committed.
    const first = await order(shop, 30);
    await request(server).post(`/sales-orders/${first.id}/confirm`).set(...authHeader(clerk)).expect(status(201));
    const check = (await request(server).get(`/customers/${shop}/credit-check?amountMinorUnits=60000`).set(...authHeader(owner)).expect(200)).body;
    expect(check).toMatchObject({ mode: 'block', balanceMinorUnits: '0', pendingOrdersMinorUnits: '60000', exposureMinorUnits: '120000', exceeded: true });

    // Another 600: 1,200 > 1,000.
    const second = await order(shop, 30);
    const refused = await request(server).post(`/sales-orders/${second.id}/confirm`).set(...authHeader(clerk)).expect(422);
    expect(refused.body.code).toBe('CUSTOMER.CREDIT_LIMIT_EXCEEDED');
    const noReason = await request(server).post(`/sales-orders/${second.id}/confirm`).set(...authHeader(owner)).send({}).expect(422);
    expect(noReason.body.code).toBe('CUSTOMER.CREDIT_OVERRIDE_REASON_REQUIRED');
    await request(server)
      .post(`/sales-orders/${second.id}/confirm`)
      .set(...authHeader(owner))
      .send({ creditOverrideReason: 'عميل قديم ووعد بالسداد الأسبوع ده' })
      .expect(status(201));

    // The audit log keeps who, why and the numbers (written by a listener: give it a moment).
    let audit: { metadata: unknown } | undefined;
    for (let i = 0; i < 20 && !audit; i += 1) {
      audit = await db.selectFrom('audit_logs').select('metadata').where('action', '=', 'credit_override').where('entity_id', '=', shop).executeTakeFirst();
      if (!audit) await new Promise((resolve) => setTimeout(resolve, 250));
    }
    expect(audit?.metadata).toMatchObject({ reason: 'عميل قديم ووعد بالسداد الأسبوع ده', documentType: 'sales_order', documentId: second.id, limit: '1000.00', exposure: '1200.00' });
  });

  it('warns or blocks a sale to a customer with an invoice past its due date', async () => {
    const { server, customer, order } = await setup();
    await request(server).patch('/app-settings').set(...authHeader(owner)).send({ 'sales.creditLimitMode': 'off', 'sales.overdueInvoiceMode': 'warn', 'sales.overdueGraceDays': 0 }).expect(status(200));
    const shop = await customer(null);

    // An invoice due a week ago, unpaid.
    const old = await order(shop, 5);
    await request(server).post(`/sales-orders/${old.id}/confirm`).set(...authHeader(owner)).expect(status(201));
    const due = new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10);
    const invoice = (
      await request(server)
        .post('/sales-invoices')
        .set(...authHeader(owner))
        .send({ salesOrderId: old.id, lines: [{ salesOrderLineId: old.lines[0]!.id, quantityInvoiced: 5 }], invoiceDate: due, dueDate: due })
        .expect(status(201))
    ).body.id as string;
    await request(server).post(`/sales-invoices/${invoice}/post`).set(...authHeader(owner)).expect(status(201));

    const check = (await request(server).get(`/customers/${shop}/credit-check`).set(...authHeader(clerk)).expect(200)).body;
    expect(check).toMatchObject({ overdueMode: 'warn', overdueCount: 1, overdueMinorUnits: '10000', oldestOverdueDays: 7 });

    // warn: the clerk goes ahead.
    const next = await order(shop, 1);
    await request(server).post(`/sales-orders/${next.id}/confirm`).set(...authHeader(clerk)).expect(status(201));

    // Grace days longer than the delay: not overdue.
    await request(server).patch('/app-settings').set(...authHeader(owner)).send({ 'sales.overdueGraceDays': 10 }).expect(status(200));
    expect((await request(server).get(`/customers/${shop}/credit-check`).set(...authHeader(clerk)).expect(200)).body.overdueCount).toBe(0);

    // block: refused for the clerk.
    await request(server).patch('/app-settings').set(...authHeader(owner)).send({ 'sales.overdueInvoiceMode': 'block', 'sales.overdueGraceDays': 0 }).expect(status(200));
    const blocked = await order(shop, 1);
    const refused = await request(server).post(`/sales-orders/${blocked.id}/confirm`).set(...authHeader(clerk)).expect(422);
    expect(refused.body).toMatchObject({ code: 'CUSTOMER.OVERDUE_INVOICES' });
    await request(server).post(`/sales-orders/${blocked.id}/confirm`).set(...authHeader(owner)).send({ creditOverrideReason: 'دفع جزء كاش' }).expect(status(201));
  });
});
