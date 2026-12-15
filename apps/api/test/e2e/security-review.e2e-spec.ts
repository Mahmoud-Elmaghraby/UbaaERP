import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { createE2eApp } from './app';
import { createTenantKyselyClient } from '../../src/database/tenant/kysely-client';
import { mustGetTestDatabaseUrl } from '../support/test-tenant';
import { authHeader, loginAs, type LoggedInSession } from './auth-helpers';
import { E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD } from './global-setup';

/**
 * Fixes from the security review of 2026-12-09:
 *  - the branch and rep checks read the path lower-cased (Express routes ignore case, so /Treasuries/<id> reached
 *    the handler while the check looked for "treasuries");
 *  - "PIN taken" answers are capped per user (they reveal supervisors' till PINs);
 *  - nobody grants more than they hold, and only someone else changes your role.
 */
describe('Security review fixes (e2e)', () => {
  let app: INestApplication;
  let owner: LoggedInSession;
  const schema = () => process.env.TEST_E2E_TENANT_SCHEMA as string;
  const password = 'Password12345';

  beforeAll(async () => {
    app = await createE2eApp();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    owner = await loginAs(app, schema(), E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD);
  });

  const status = (code: number) => (r: request.Response) => {
    if (r.status !== code) throw new Error(`expected ${code}, got ${r.status}: ${JSON.stringify(r.body)}`);
  };
  const suffix = () => `${Date.now().toString().slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;

  async function newUser(s: string, label: string, permissionKeys: string[], branchIds: string[] = []) {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const role = (await request(server).post('/roles').set(...auth).send({ name: `${label} ${s}`, permissionKeys }).expect(status(201))).body.id as string;
    const email = `${label}-${s}@e2e.test`;
    const id = (await request(server).post('/users').set(...auth).send({ email, password, fullName: `${label} ${s}`, roleId: role }).expect(status(201))).body.id as string;
    if (branchIds.length) await request(server).patch(`/users/${id}/branch-access`).set(...auth).send({ branchIds }).expect(status(200));
    return { id, role, email, session: () => loginAs(app, schema(), email, password) };
  }

  it('a branch-limited user is refused another branch’s treasury whatever the letter case of the path', async () => {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const s = suffix();
    const branches = (await request(server).get('/branches').set(...auth).expect(200)).body as { id: string; isMain: boolean }[];
    const hq = branches.find((b) => b.isMain)!.id;
    const shop = (await request(server).post('/branches').set(...auth).send({ name: `فرع أمان ${s}`, code: `SR-${s}` }).expect(status(201))).body.id as string;
    const hqSafe = (
      await request(server)
        .post('/treasuries')
        .set(...auth)
        .send({ code: `SRH-${s}`, name: `خزنة أمان ${s}`, kind: 'cash', currency: 'EGP', branchId: hq })
        .expect(status(201))
    ).body.id as string;

    const clerk = await newUser(s, 'shop-only', ['treasury.view', 'inventory.reports.view', 'inventory.costs.view'], [shop]);
    const clerkAuth = authHeader(await clerk.session());
    for (const path of [
      `/treasuries/${hqSafe}`,
      `/Treasuries/${hqSafe}`,
      `/TREASURIES/${hqSafe.toUpperCase()}`,
      // A treasury's printed statement (was not mapped to the treasury's branch).
      `/print/treasury_statement/${hqSafe}`,
      // A print type nobody mapped is closed by default.
      `/print/not_mapped_yet/${hqSafe}`,
      // Every warehouse's stock value, like the balance sheet.
      '/inventory-reports/valuation-summary',
    ]) {
      const res = await request(server).get(path).set(...clerkAuth);
      expect({ path, status: res.status, code: res.body.code }).toEqual({ path, status: 403, code: 'BRANCH.ACCESS_DENIED' });
    }
    // A stock report over every warehouse needs one of the user's warehouses named.
    const itemCard = await request(server).get(`/inventory-reports/item-card?productVariantId=${hqSafe}`).set(...clerkAuth);
    expect([itemCard.status, itemCard.body.code]).toEqual([403, 'BRANCH.WAREHOUSE_REQUIRED']);
  });

  it('the sales analysis keeps a branch-limited user to their branches and a rep to their own sales', async () => {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const s = suffix();
    const egp = (minor: string) => ({ amountMinorUnits: minor, currency: 'EGP' });
    // A sale on the owner's (main) branch, with no rep.
    const product = (await request(server).post('/products').set(...auth).send({ code: `SA-${s}`, name: `صنف تحليل ${s}` }).expect(status(201))).body;
    const customer = (await request(server).post('/customers').set(...auth).send({ name: `عميل تحليل ${s}`, defaultCurrency: 'EGP' }).expect(status(201))).body.id as string;
    const order = (
      await request(server)
        .post('/sales-orders')
        .set(...auth)
        .send({ customerId: customer, lines: [{ productVariantId: product.variants[0].id as string, quantity: 2, unitPrice: egp('1500') }] })
        .expect(status(201))
    ).body as { id: string; lines: { id: string }[] };
    await request(server).post(`/sales-orders/${order.id}/confirm`).set(...auth).expect(status(201));
    const invoice = (
      await request(server)
        .post('/sales-invoices')
        .set(...auth)
        .send({ salesOrderId: order.id, lines: [{ salesOrderLineId: order.lines[0]!.id, quantityInvoiced: 2 }] })
        .expect(status(201))
    ).body.id as string;
    await request(server).post(`/sales-invoices/${invoice}/post`).set(...auth).expect(status(201));

    const today = new Date().toISOString().slice(0, 10);
    const path = `/sales-reports/analysis?groupBy=item&fromDate=${today}&toDate=${today}`;
    const sold = (res: request.Response) => (res.body.rows as { label: string }[]).some((r) => r.label.includes(`صنف تحليل ${s}`));
    expect(sold(await request(server).get(path).set(...auth).expect(200))).toBe(true);

    const shop = (await request(server).post('/branches').set(...auth).send({ name: `فرع تحليل ${s}`, code: `SA-${s}` }).expect(status(201))).body.id as string;
    const branchUser = await newUser(s, 'shop-analyst', ['sales.view', 'sales.view_all', 'sales.reports.view'], [shop]);
    // Express 5 re-parsed req.query on every read, so the branch filter the API adds was lost.
    expect(sold(await request(server).get(path).set(...authHeader(await branchUser.session())).expect(200))).toBe(false);

    // A rep (no 'sales.view_all') with no rep record sees no one's sales.
    const rep = await newUser(s, 'rep-analyst', ['sales.view', 'sales.reports.view']);
    expect(sold(await request(server).get(path).set(...authHeader(await rep.session())).expect(200))).toBe(false);
  });

  it('a user linked to a sales rep after logging in works as that rep without logging in again', async () => {
    const server = app.getHttpServer();
    const s = suffix();
    const user = await newUser(s, 'late-rep', ['sales.view', 'sales.create']);
    const session = authHeader(await user.session());
    const customer = { name: `عميل مندوب ${s}`, defaultCurrency: 'EGP' };
    const refused = await request(server).post('/customers').set(...session).send(customer).expect(403);
    expect(refused.body.code).toBe('SALES.SCOPE_NO_REP');

    // Linked straight in the table: the e2e tenant may have the reps module switched off, and only the link matters here.
    const rep = randomUUID();
    const db = createTenantKyselyClient(mustGetTestDatabaseUrl(), schema());
    try {
      await db.insertInto('sales_reps').values({ id: rep, code: `LR-${s}`, name: `مندوب ${s}`, user_id: user.id }).execute();
    } finally {
      await db.destroy();
    }
    // Same token: the rep is read on the request, and the new customer lands on it.
    const created = await request(server).post('/customers').set(...session).send(customer).expect(status(201));
    expect(created.body.salesRepId).toBe(rep);
    const mine = await request(server).get(`/customers?search=${encodeURIComponent(customer.name)}`).set(...session).expect(200);
    expect(JSON.stringify(mine.body)).toContain(created.body.id);
  });

  it('“PIN taken” is answered at most 3 times a day per user, then setting a PIN is locked', async () => {
    const server = app.getHttpServer();
    const s = suffix();
    const supervisor = await newUser(s, 'pin-sup', ['pos.supervise']);
    const pin = String(100000 + Math.floor(Math.random() * 899999));
    await request(server).post('/users/me/pos-pin').set(...authHeader(await supervisor.session())).send({ pin, currentPassword: password }).expect(status(204));

    const prober = await newUser(s, 'pin-probe', ['pos.supervise']);
    const proberAuth = authHeader(await prober.session());
    for (let i = 0; i < 3; i += 1) {
      const res = await request(server).post('/users/me/pos-pin').set(...proberAuth).send({ pin, currentPassword: password });
      expect(res.body.code).toBe('POS_APPROVAL.PIN_TAKEN');
    }
    const locked = await request(server).post('/users/me/pos-pin').set(...proberAuth).send({ pin, currentPassword: password });
    expect(locked.body.code).toBe('POS_APPROVAL.PIN_SET_LOCKED');
    // Locked for any PIN, not only the taken one.
    const other = await request(server).post('/users/me/pos-pin').set(...proberAuth).send({ pin: '4826', currentPassword: password });
    expect(other.body.code).toBe('POS_APPROVAL.PIN_SET_LOCKED');
  });

  it('a user manager can neither change their own role nor hand out permissions they lack', async () => {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const s = suffix();
    const manager = await newUser(s, 'user-mgr', ['users.manage', 'roles.manage', 'sales.view']);
    const managerAuth = authHeader(await manager.session());
    const bigRole = (
      await request(server).post('/roles').set(...auth).send({ name: `كل حاجة ${s}`, permissionKeys: ['users.manage', 'roles.manage', 'accounting.manage'] }).expect(status(201))
    ).body.id as string;

    // Own role: refused.
    const self = await request(server).patch(`/users/${manager.id}`).set(...managerAuth).send({ roleId: bigRole });
    expect(self.body.code).toBe('USER.CANNOT_CHANGE_OWN_ROLE');

    // Another user onto a role holding more than the manager: refused; onto one within the manager's own: fine.
    const clerk = await newUser(s, 'clerk', ['sales.view']);
    const tooMuch = await request(server).patch(`/users/${clerk.id}`).set(...managerAuth).send({ roleId: bigRole });
    expect(tooMuch.body.code).toBe('ROLE.GRANT_EXCEEDS_OWN');
    const small = (await request(server).post('/roles').set(...managerAuth).send({ name: `بيع ${s}`, permissionKeys: ['sales.view'] }).expect(status(201))).body.id as string;
    await request(server).patch(`/users/${clerk.id}`).set(...managerAuth).send({ roleId: small }).expect(status(200));

    // Roles: creating or adding a permission the manager lacks is refused, including on the manager's own role.
    const create = await request(server).post('/roles').set(...managerAuth).send({ name: `محاسب ${s}`, permissionKeys: ['accounting.manage'] });
    expect(create.body.code).toBe('ROLE.GRANT_EXCEEDS_OWN');
    const addOwn = await request(server)
      .patch(`/roles/${manager.role}`)
      .set(...managerAuth)
      .send({ permissionKeys: ['users.manage', 'roles.manage', 'sales.view', 'accounting.manage'] });
    expect(addOwn.body.code).toBe('ROLE.GRANT_EXCEEDS_OWN');
    // A role that already holds more may still be edited, as long as nothing is added.
    await request(server).patch(`/roles/${bigRole}`).set(...managerAuth).send({ permissionKeys: ['users.manage', 'accounting.manage'] }).expect(status(200));
  });
});
