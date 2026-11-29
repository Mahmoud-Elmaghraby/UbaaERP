import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createE2eApp } from './app';
import { authHeader, loginAs, type LoggedInSession } from './auth-helpers';
import { E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD } from './global-setup';
import type { Kysely } from 'kysely';
import { createTenantKyselyClient, type TenantDatabase } from '../../src/database/tenant/kysely-client';
import { mustGetTestDatabaseUrl } from '../support/test-tenant';
import { serializeModuleToggles } from './module-toggle-lock';

/**
 * Treasuries and branches (gaps #97, #101, #102, #103, #104 — migration 0155):
 *  - #101 the default cash box is per branch: a shop's cash receipt lands in the shop's box, not HQ's;
 *  - #104 per-user deposit / withdraw rights on each treasury, applied without a new login;
 *  - #102 a shop sends cash to HQ's safe and sees the transfers HQ sends it;
 *  - #103 a received cheque of another branch can't be collected by id;
 *  - #97  the POS drawer brings change only from a treasury of the shift's branch, with a supervisor.
 */
describe('Treasury access and branches (e2e)', () => {
  let app: INestApplication;
  let owner: LoggedInSession;
  let db: Kysely<TenantDatabase>;
  const schema = () => process.env.TEST_E2E_TENANT_SCHEMA as string;
  const egp = (minor: string) => ({ amountMinorUnits: minor, currency: 'EGP' });
  const today = new Date().toISOString().slice(0, 10);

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

  // The cheques and POS modules are switched on for these tests (other files share the tenant).
  serializeModuleToggles(() => db, ['cheques', 'pos']);
  beforeEach(async () => {
    for (const key of ['cheques', 'pos']) {
      await db
        .insertInto('tenant_feature_toggles')
        .values({ feature_key: key, enabled: true })
        .onConflict((oc) => oc.column('feature_key').doUpdateSet({ enabled: true }))
        .execute();
    }
    owner = await loginAs(app, schema(), E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD);
  });

  /** supertest .expect() that shows the response body when the status is wrong. */
  const status = (code: number) => (r: request.Response) => {
    if (r.status !== code) throw new Error(`expected ${code}, got ${r.status}: ${JSON.stringify(r.body)}`);
  };

  async function newUser(s: string, label: string, permissionKeys: string[], branchIds: string[]): Promise<{ id: string; session: () => Promise<LoggedInSession> }> {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const role = await request(server).post('/roles').set(...auth).send({ name: `${label} ${s}`, permissionKeys }).expect(201);
    const email = `${label}-${s}@e2e.test`;
    const user = await request(server)
      .post('/users')
      .set(...auth)
      .send({ email, password: 'Password12345', fullName: `${label} ${s}`, roleId: role.body.id })
      .expect(201);
    if (branchIds.length) await request(server).patch(`/users/${user.body.id}/branch-access`).set(...auth).send({ branchIds }).expect(200);
    return { id: user.body.id, session: () => loginAs(app, schema(), email, 'Password12345') };
  }

  async function setup() {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const s = `${Date.now().toString().slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;
    const branches = (await request(server).get('/branches').set(...auth).expect(200)).body as { id: string; isMain: boolean }[];
    const hq = branches.find((b) => b.isMain)!.id;
    const shop = (await request(server).post('/branches').set(...auth).send({ name: `فرع ${s}`, code: `SH-${s}` }).expect(201)).body.id as string;
    const treasury = async (code: string, name: string, branchId: string, extra: Record<string, unknown> = {}) =>
      (
        await request(server)
          .post('/treasuries')
          .set(...auth)
          .send({ code: `${code}-${s}`, name: `${name} ${s}`, kind: 'cash', currency: 'EGP', branchId, ...extra })
          .expect(201)
      ).body.id as string;
    const drawer = await treasury('DR', 'درج الفرع', shop, { isDefault: true, openingBalanceMinorUnits: '50000', openingBalanceDate: '2026-01-01' });
    const shopSafe = await treasury('SS', 'خزنة الفرع', shop, { openingBalanceMinorUnits: '80000', openingBalanceDate: '2026-01-01' });
    const hqSafe = await treasury('HQ', 'خزنة الرئيسي', hq, { openingBalanceMinorUnits: '90000', openingBalanceDate: '2026-01-01' });
    const categories = await request(server).get('/treasury-categories?kind=expense').set(...auth).expect(200);
    const expenseItem = categories.body.find((c: { isActive: boolean }) => c.isActive).id as string;
    const incomeItem = (await request(server).get('/treasury-categories?kind=income').set(...auth).expect(200)).body[0].id as string;
    return { s, hq, shop, drawer, shopSafe, hqSafe, expenseItem, incomeItem };
  }

  it('#101 / #104 / #102: branch default box, deposit / withdraw rights, cash to HQ and transfers received', async () => {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const { s, shop, drawer, shopSafe, hqSafe, expenseItem, incomeItem } = await setup();

    // #101: the shop's default box doesn't take over the company's (main branch) default.
    const ownerLookup = (await request(server).get('/treasuries/lookup').set(...auth).expect(200)).body as { id: string; isDefault: boolean; branchId: string; kind: string }[];
    expect(ownerLookup.find((t) => t.id === drawer)!.isDefault).toBe(true);
    expect(ownerLookup.some((t) => t.isDefault && t.kind === 'cash' && t.branchId !== shop)).toBe(true);

    const clerk = await newUser(s, 'shop-clerk', ['treasury.view', 'treasury.vouchers.manage', 'sales.view', 'sales.view_all', 'sales.create', 'sales.payments.post'], [shop]);
    let session = await clerk.session();

    // #101: a cash receipt with no treasury named lands in the shop's default box.
    const customer = await request(server).post('/customers').set(...auth).send({ name: `عميل خزائن ${s}`, defaultCurrency: 'EGP' }).expect(201);
    const receipt = await request(server)
      .post('/payments-received')
      .set(...authHeader(session))
      .send({ customerId: customer.body.id, amount: egp('1500'), paymentMethod: 'cash', paymentDate: today })
      .expect(status(201));
    expect(receipt.body.treasuryId).toBe(drawer);

    // #104: the clerk may only receive into the drawer.
    await request(server)
      .put(`/users/${clerk.id}/treasury-access`)
      .set(...auth)
      .send({ treasuries: [{ treasuryId: drawer, canDeposit: true, canWithdraw: false }], defaultTreasuryId: drawer })
      .expect(200);
    session = await clerk.session();
    const lookup = (await request(server).get('/treasuries/lookup').set(...authHeader(session)).expect(200)).body as {
      id: string;
      canDeposit: boolean;
      canWithdraw: boolean;
      isMyDefault: boolean;
    }[];
    expect(lookup.find((t) => t.id === drawer)).toMatchObject({ canDeposit: true, canWithdraw: false, isMyDefault: true });
    expect(lookup.find((t) => t.id === shopSafe)).toMatchObject({ canDeposit: false, canWithdraw: false });
    const visible = (await request(server).get('/treasuries').set(...authHeader(session)).expect(200)).body as { id: string }[];
    expect(visible.map((t) => t.id)).toEqual([drawer]);
    await request(server).get(`/treasuries/${shopSafe}/statement`).set(...authHeader(session)).expect(422);

    const voucher = (body: Record<string, unknown>, who: LoggedInSession) =>
      request(server).post('/treasury-vouchers').set(...authHeader(who)).send({ voucherDate: today, amountMinorUnits: '1000', ...body });
    await voucher({ kind: 'income', treasuryId: drawer, categoryId: incomeItem }, session).expect(201);
    const refused = await voucher({ kind: 'expense', treasuryId: drawer, categoryId: expenseItem }, session).expect(422);
    expect(refused.body.code).toBe('TREASURY.WITHDRAW_DENIED');
    await voucher({ kind: 'income', treasuryId: shopSafe, categoryId: incomeItem }, session).expect(422);

    // Granting the withdraw right applies at once — no new login.
    await request(server)
      .put(`/users/${clerk.id}/treasury-access`)
      .set(...auth)
      .send({ treasuries: [{ treasuryId: drawer, canDeposit: true, canWithdraw: true }], defaultTreasuryId: drawer })
      .expect(200);
    await voucher({ kind: 'expense', treasuryId: drawer, categoryId: expenseItem }, session).expect(201);

    // A default box outside the ticked ones is refused.
    await request(server)
      .put(`/users/${clerk.id}/treasury-access`)
      .set(...auth)
      .send({ treasuries: [{ treasuryId: drawer, canDeposit: true, canWithdraw: true }], defaultTreasuryId: shopSafe })
      .expect(422);

    // #102: the shop sends cash to HQ's safe (a treasury of another branch it can't otherwise use)…
    const targets = (await request(server).get('/treasuries/transfer-targets').set(...authHeader(session)).expect(200)).body as { id: string }[];
    expect(targets.map((t) => t.id)).toContain(hqSafe);
    const sent = await voucher({ kind: 'transfer', treasuryId: drawer, toTreasuryId: hqSafe }, session).expect(201);
    // …and sees what HQ sends it, which it may open but not cancel.
    const received = await voucher({ kind: 'transfer', treasuryId: hqSafe, toTreasuryId: drawer }, owner).expect(201);
    const list = (await request(server).get('/treasury-vouchers').set(...authHeader(session)).expect(200)).body as { id: string }[];
    expect(list.map((v) => v.id)).toEqual(expect.arrayContaining([sent.body.id, received.body.id]));
    await request(server).get(`/treasury-vouchers/${received.body.id}`).set(...authHeader(session)).expect(200);
    await request(server).post(`/treasury-vouchers/${received.body.id}/cancel`).set(...authHeader(session)).send({ reason: 'غلط' }).expect(403);
    // A transfer between HQ treasuries stays out of the shop's list.
    const hqOnly = await voucher({ kind: 'transfer', treasuryId: hqSafe, toTreasuryId: ownerLookup.find((t) => t.isDefault && t.kind === 'cash' && t.branchId !== shop)!.id }, owner).expect(201);
    const list2 = (await request(server).get('/treasury-vouchers').set(...authHeader(session)).expect(200)).body as { id: string }[];
    expect(list2.map((v) => v.id)).not.toContain(hqOnly.body.id);
  });

  it('#103: a received cheque of another branch cannot be collected or bounced by id', async () => {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const { s, shop, drawer } = await setup();
    const customer = await request(server).post('/customers').set(...auth).send({ name: `عميل شيك ${s}`, defaultCurrency: 'EGP' }).expect(201);
    const cheque = await request(server)
      .post('/payments-received')
      .set(...auth)
      .send({ customerId: customer.body.id, amount: egp('2500'), paymentMethod: 'check', paymentDate: today, cheque: { number: `CH-${s}`, dueDate: today } })
      .expect(status(201));
    await request(server).post(`/payments-received/${cheque.body.id}/post`).set(...auth).expect(status(201));
    const clerk = await newUser(s, 'cheque-clerk', ['sales.view', 'sales.view_all', 'sales.payments.post', 'treasury.view'], [shop]);
    const session = await clerk.session();
    await request(server).post(`/cheques/received/${cheque.body.id}/collect`).set(...authHeader(session)).send({ treasuryId: drawer, date: today }).expect(403);
    await request(server).post(`/cheques/received/${cheque.body.id}/bounce`).set(...authHeader(session)).send({ date: today }).expect(403);
  });

  it('#97: the POS drawer brings change only from a treasury of the shift’s branch, approved by a supervisor', async () => {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const { s, shop, drawer, shopSafe, hqSafe } = await setup();
    const warehouse = await request(server).post('/warehouses').set(...auth).send({ code: `PW-${s}`, name: `مخزن ${s}`, branchId: shop }).expect(201);
    const supervisor = await newUser(s, 'pos-super', ['pos.use', 'pos.supervise', 'sales.view', 'sales.view_all', 'treasury.view'], []);
    const session = await supervisor.session();
    const shift = await request(server)
      .post('/pos-sessions')
      .set(...authHeader(session))
      .send({ openingCashAmount: egp('0'), warehouseId: warehouse.body.id, treasuryId: drawer })
      .expect(status(201));
    const options = (await request(server).get(`/pos-drawer/${shift.body.id}/options`).set(...authHeader(session)).expect(200)).body as {
      sources: { id: string }[];
      destinations: { id: string }[];
    };
    expect(options.sources.map((t) => t.id)).toContain(shopSafe);
    expect(options.sources.map((t) => t.id)).not.toContain(hqSafe);
    expect(options.destinations.map((t) => t.id)).toContain(hqSafe);

    const move = (otherTreasuryId: string) =>
      request(server)
        .post(`/pos-drawer/${shift.body.id}/movements`)
        .set(...authHeader(session))
        .send({ kind: 'from_treasury', amount: egp('2000'), otherTreasuryId });
    const otherBranch = await move(hqSafe).expect(422);
    expect(otherBranch.body.code).toBe('TREASURY_VOUCHER.POS_SOURCE_OTHER_BRANCH');
    await move(shopSafe).expect(201);

    // The supervisor limited to receiving into the drawer may no longer take change out of the shop's safe.
    await request(server)
      .put(`/users/${supervisor.id}/treasury-access`)
      .set(...auth)
      .send({ treasuries: [{ treasuryId: drawer, canDeposit: true, canWithdraw: false }], defaultTreasuryId: null })
      .expect(200);
    const denied = await move(shopSafe).expect(422);
    expect(denied.body.code).toBe('TREASURY.WITHDRAW_DENIED');
    await request(server)
      .post(`/pos-sessions/${shift.body.id}/close`)
      .set(...authHeader(session))
      .send({ countedCashAmount: egp('2000') });
  });
});
