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
 * Who collected a receipt (gap #95, migration 0175): the customer's rep by default; a rep limited to their own records
 * is always recorded as the collector; the accountant changes it (audited); a rep sees what they collected for another
 * rep's customer; the receipts list filters by collector; «collections per rep» splits by method and allocation.
 */
describe('Receipt collector and collections per rep (e2e)', () => {
  let app: INestApplication;
  let owner: LoggedInSession;
  let db: Kysely<TenantDatabase>;
  const schema = () => process.env.TEST_E2E_TENANT_SCHEMA as string;
  const egp = (minor: string) => ({ amountMinorUnits: minor, currency: 'EGP' });
  const toggleKeys = ['sales.reps', 'sales.sales_orders', 'sales.deliveries', 'cheques'];
  const status = (code: number) => (r: request.Response) => {
    if (r.status !== code) throw new Error(`expected ${code}, got ${r.status}: ${JSON.stringify(r.body)}`);
  };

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
    for (const [key, enabled] of [
      ['sales.reps', true],
      ['sales.sales_orders', false],
      ['sales.deliveries', false],
      ['cheques', true],
    ] as const) {
      await db
        .insertInto('tenant_feature_toggles')
        .values({ feature_key: key, enabled })
        .onConflict((oc) => oc.column('feature_key').doUpdateSet({ enabled }))
        .execute();
    }
    owner = await loginAs(app, schema(), E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD);
  });

  it('records, scopes, changes and reports who collected each receipt', async () => {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const s = Date.now().toString().slice(-7);
    const branches = (await request(server).get('/branches').set(...auth).expect(200)).body as { id: string; isMain: boolean }[];
    const hq = branches.find((b) => b.isMain)!.id;
    const box = (await request(server).post('/treasuries').set(...auth).send({ code: `RC-${s}`, name: `عهدة تحصيل ${s}`, kind: 'cash', currency: 'EGP', branchId: hq }).expect(status(201)))
      .body.id as string;

    // Rep A is a user limited to their own records; rep B is not a user.
    const role = await request(server)
      .post('/roles')
      .set(...auth)
      .send({ name: `محصّل ${s}`, permissionKeys: ['sales.view', 'sales.create', 'sales.payments.post', 'sales.reports.view'] })
      .expect(status(201));
    const email = `collector-${s}@e2e.test`;
    const repUser = await request(server).post('/users').set(...auth).send({ email, password: 'Password12345', fullName: `محصّل ${s}`, roleId: role.body.id }).expect(status(201));
    await request(server)
      .put(`/users/${repUser.body.id}/treasury-access`)
      .set(...auth)
      .send({ treasuries: [{ treasuryId: box, canDeposit: true, canWithdraw: false }], defaultTreasuryId: box })
      .expect(status(200));
    const repA = (await request(server).post('/sales-reps').set(...auth).send({ code: `RA-${s}`, name: `محصّل أ ${s}`, userId: repUser.body.id }).expect(status(201))).body.id as string;
    const repB = (await request(server).post('/sales-reps').set(...auth).send({ code: `RB-${s}`, name: `مندوب ب ${s}` }).expect(status(201))).body.id as string;
    const inactive = (await request(server).post('/sales-reps').set(...auth).send({ code: `RX-${s}`, name: `موقوف ${s}` }).expect(status(201))).body;
    await request(server).put(`/sales-reps/${inactive.id}`).set(...auth).send({ code: inactive.code, name: inactive.name, isActive: false }).expect(status(200));

    const customerA = (await request(server).post('/customers').set(...auth).send({ name: `عميل أ ${s}`, defaultCurrency: 'EGP', salesRepId: repA }).expect(status(201))).body.id as string;
    const customerB = (await request(server).post('/customers').set(...auth).send({ name: `عميل ب ${s}`, defaultCurrency: 'EGP', salesRepId: repB }).expect(status(201))).body.id as string;

    // A posted invoice of 300.00 on customer B, to allocate to.
    const service = (await request(server).post('/products').set(...auth).send({ code: `RCS-${s}`, name: `خدمة ${s}`, itemType: 'service' }).expect(status(201))).body;
    const warehouseId = (await request(server).post('/warehouses').set(...auth).send({ code: `RCW-${s}`, name: `مخزن ${s}` }).expect(status(201))).body.id as string;
    const invoice = await request(server)
      .post('/sales-invoices')
      .set(...auth)
      .send({ customerId: customerB, warehouseId, directLines: [{ productVariantId: service.variants[0].id, quantity: 1, unitPrice: egp('30000'), taxRuleIds: [] }] })
      .expect(status(201));
    await request(server).post(`/sales-invoices/${invoice.body.id}/post`).set(...auth).expect(status(201));

    const receive = async (session: [string, string], body: Record<string, unknown>) =>
      (await request(server).post('/payments-received').set(...session).send({ paymentMethod: 'cash', treasuryId: box, ...body }).expect(status(201))).body as {
        id: string;
        collectedByRepId: string | null;
      };
    const post = (id: string) => request(server).post(`/payments-received/${id}/post`).set(...auth).expect(status(201));

    // Default: the customer's rep (the owner is linked to no rep).
    const byDefault = await receive(auth, { customerId: customerB, amount: egp('20000'), allocations: [{ salesInvoiceId: invoice.body.id, allocatedAmount: egp('15000') }] });
    expect(byDefault.collectedByRepId).toBe(repB);
    // Chosen by the accountant: rep A collects 100.00 cash for rep B's customer; nobody for another.
    const forOther = await receive(auth, { customerId: customerB, amount: egp('10000'), collectedByRepId: repA });
    expect(forOther.collectedByRepId).toBe(repA);
    const nobody = await receive(auth, { customerId: customerB, amount: egp('5000'), collectedByRepId: null });
    expect(nobody.collectedByRepId).toBeNull();
    // A cheque collected by rep B.
    const cheque = await receive(auth, {
      customerId: customerB,
      amount: egp('7000'),
      paymentMethod: 'check',
      treasuryId: undefined,
      collectedByRepId: repB,
      cheque: { number: `CH-${s}`, dueDate: '2030-01-01' },
    });
    // An inactive or unknown rep is refused.
    const refused = await request(server).post('/payments-received').set(...auth).send({ customerId: customerB, amount: egp('100'), paymentMethod: 'cash', treasuryId: box, collectedByRepId: inactive.id });
    expect(refused.status).toBe(422);
    expect(refused.body.code).toBe('PAYMENT.COLLECTOR_INVALID');

    // The rep user is always the collector of what they record, whatever they send.
    const repAuth = authHeader(await loginAs(app, schema(), email, 'Password12345'));
    const own = await receive(repAuth, { customerId: customerA, amount: egp('4000'), collectedByRepId: repB });
    expect(own.collectedByRepId).toBe(repA);
    for (const id of [byDefault.id, forOther.id, nobody.id, cheque.id, own.id]) await post(id);

    // The rep sees the receipt they collected for rep B's customer, not rep B's own.
    await request(server).get(`/payments-received/${forOther.id}`).set(...repAuth).expect(status(200));
    await request(server).get(`/payments-received/${byDefault.id}`).set(...repAuth).expect(status(403));
    const repList = (await request(server).get('/payments-received/register').query({ limit: 50, q: s }).set(...repAuth).expect(status(200))).body as { items: { id: string }[] };
    expect(repList.items.map((r) => r.id).sort()).toEqual([forOther.id, own.id].sort());
    // …and may only name themselves as the collector.
    await request(server).patch(`/payments-received/${forOther.id}/collector`).set(...repAuth).send({ salesRepId: repB }).expect(status(403));

    // The list filters by collector (and 'none'), with the collector's name.
    const listOf = async (salesRepId: string) =>
      ((await request(server).get('/payments-received/register').query({ limit: 50, q: s, salesRepId }).set(...auth).expect(status(200))).body as {
        items: { id: string; collectedByRepName: string | null }[];
      }).items;
    expect((await listOf(repB)).map((r) => r.id).sort()).toEqual([byDefault.id, cheque.id].sort());
    expect((await listOf('none')).map((r) => r.id)).toEqual([nobody.id]);
    expect((await listOf(repA)).every((r) => r.collectedByRepName === `محصّل أ ${s}`)).toBe(true);

    // The report: rep B — 200.00 cash (150.00 allocated) + 70.00 cheque; rep A — 100.00 + 40.00 cash, nothing allocated.
    const report = async (session: [string, string]) =>
      (await request(server).get('/sales-reports/collections').query({ fromDate: '2000-01-01', toDate: '2099-12-31' }).set(...session).expect(status(200))).body as {
        rows: Record<string, unknown>[];
      };
    const full = await report(auth);
    expect(full.rows.find((r) => r.salesRepId === repB)).toMatchObject({
      receiptCount: 2,
      totalMinorUnits: '27000',
      cashMinorUnits: '20000',
      chequeMinorUnits: '7000',
      otherMinorUnits: '0',
      allocatedMinorUnits: '15000',
      unallocatedMinorUnits: '12000',
    });
    expect(full.rows.find((r) => r.salesRepId === repA)).toMatchObject({ receiptCount: 2, totalMinorUnits: '14000', cashMinorUnits: '14000', allocatedMinorUnits: '0' });
    expect(full.rows.some((r) => r.salesRepId === null)).toBe(true);
    // The rep sees only their own row.
    const mine = await report(repAuth);
    expect(mine.rows.map((r) => r.salesRepId)).toEqual([repA]);

    // The accountant moves a receipt to rep A: audited, and the report follows; a cancelled one can't change.
    const moved = await request(server).patch(`/payments-received/${byDefault.id}/collector`).set(...auth).send({ salesRepId: repA }).expect(status(200));
    expect(moved.body).toMatchObject({ collectedByRepId: repA, collectedByRepName: `محصّل أ ${s}` });
    const after = await report(auth);
    expect(after.rows.find((r) => r.salesRepId === repA)).toMatchObject({ receiptCount: 3, totalMinorUnits: '34000', allocatedMinorUnits: '15000' });
    let audited = false;
    for (let i = 0; i < 20 && !audited; i += 1) {
      audited = Boolean(
        await db.selectFrom('audit_logs').select('id').where('entity_id', '=', byDefault.id).where('action', '=', 'updated').executeTakeFirst(),
      );
      if (!audited) await new Promise((resolve) => setTimeout(resolve, 250));
    }
    expect(audited).toBe(true);
    const draft = await receive(auth, { customerId: customerB, amount: egp('100') });
    await request(server).post(`/payments-received/${draft.id}/cancel`).set(...auth).expect(status(201));
    const cancelled = await request(server).patch(`/payments-received/${draft.id}/collector`).set(...auth).send({ salesRepId: repB });
    expect(cancelled.status).toBe(422);
    expect(cancelled.body.code).toBe('PAYMENT.COLLECTOR_CANCELLED');
  });
});
