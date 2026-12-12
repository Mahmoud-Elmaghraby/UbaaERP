import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaClient } from '../../src/database/public/prisma-client';
import type { FakeConnector } from '../../src/modules/connectors/fake/fake-connector';
import { createStaffUser } from '../../src/modules/customers/infrastructure/create-staff.command';
import { addSourceCustomer, createAppWithFakeConnectors, egp } from '../support/fake-storefront-app';
import { provisionTestStorefront, type TestStorefront } from '../support/storefront-tenant';

/** `/app/v1/account/*`: read live from the source, only ever the signed-in customer's own account (plan §5 screen 6). */
const prisma = new PrismaClient();
let app: INestApplication;
let sf: TestStorefront;
let fake: FakeConnector;
let staff: string;
let alice: string;
const http = () => request(app.getHttpServer());
const H = () => ({ 'x-storefront-tenant': sf.slug });

async function customerToken(phone: string, sourceCustomerId: string) {
  const branchId = (await http().get('/panel/v1/branches').set(H()).auth(staff, { type: 'bearer' }).expect(200)).body[0].id;
  const inv = await http().post('/panel/v1/customers/invites').set(H()).auth(staff, { type: 'bearer' }).send({ phone, name: 'Owner', shopName: null, sourceCustomerId, defaultBranchId: branchId }).expect(201);
  return (await http().post('/app/v1/auth/accept-invite').set(H()).send({ phone, inviteCode: inv.body.inviteCode, password: 'customer-pass', deviceId: 'device-0001' }).expect(200)).body.accessToken as string;
}

beforeAll(async () => {
  process.env.STOREFRONT_AUTH_THROTTLE_LIMIT = '1000';
  sf = await provisionTestStorefront(prisma);
  await createStaffUser(sf.db, { email: 'staff@x.test', name: 'Staff', password: 'staff-password-1' });
  const created = await createAppWithFakeConnectors();
  app = created.app;
  fake = created.fakeFor(sf.schemaName);
  fake.branches = [{ sourceId: 'b-main', name: 'Main', active: true }];
  addSourceCustomer(fake, 'src-alice');
  addSourceCustomer(fake, 'src-bob');
  fake.customers.get('src-alice')!.creditLimit = egp(500_000);
  fake.customers.get('src-alice')!.balance = egp(120_000);
  fake.statements.set('src-alice', {
    from: '2026-11-01', to: '2026-11-30', openingBalance: egp(20_000),
    rows: [{ date: '2026-11-03', kind: 'invoice', number: 'INV-1', dueDate: '2026-11-10', debit: egp(100_000), credit: egp(0), balance: egp(120_000) }],
    totalDebit: egp(100_000), totalCredit: egp(0), closingBalance: egp(120_000),
  });
  fake.openInvoices.set('src-alice', [{ number: 'INV-1', invoiceDate: '2026-11-03', dueDate: '2026-11-10', total: egp(100_000), outstanding: egp(100_000), overdueDays: 32 }]);
  fake.openInvoices.set('src-bob', [{ number: 'BOB-1', invoiceDate: null, dueDate: null, total: egp(1), outstanding: egp(1), overdueDays: 0 }]);
  staff = (await http().post('/panel/v1/auth/login').set(H()).send({ email: 'staff@x.test', password: 'staff-password-1' }).expect(200)).body.accessToken;
  await http().post('/panel/v1/catalog/sync').set(H()).auth(staff, { type: 'bearer' });
  alice = await customerToken('01000000001', 'src-alice');
});

afterAll(async () => {
  await app?.close();
  await sf?.drop();
  await prisma.$disconnect();
});

describe('app/v1/account', () => {
  it('needs a signed-in customer', async () => {
    await http().get('/app/v1/account/context').set(H()).expect(401);
  });

  it('returns balance and credit limit', async () => {
    const res = await http().get('/app/v1/account/context').set(H()).auth(alice, { type: 'bearer' }).expect(200);
    expect(res.body).toEqual({
      creditLimit: { amountMinorUnits: '500000', currency: 'EGP' },
      balance: { amountMinorUnits: '120000', currency: 'EGP' },
      availableCredit: { amountMinorUnits: '380000', currency: 'EGP' },
      minimumOrder: null,
    });
  });

  it('passes the period to the source and returns the statement', async () => {
    const res = await http().get('/app/v1/account/statement?from=2026-11-01&to=2026-11-30').set(H()).auth(alice, { type: 'bearer' }).expect(200);
    expect(fake.calls).toContain('getStatement:2026-11-01..2026-11-30');
    expect(res.body.rows).toEqual([
      { date: '2026-11-03', kind: 'invoice', number: 'INV-1', dueDate: '2026-11-10', debit: { amountMinorUnits: '100000', currency: 'EGP' }, credit: { amountMinorUnits: '0', currency: 'EGP' }, balance: { amountMinorUnits: '120000', currency: 'EGP' } },
    ]);
    expect(res.body.closingBalance).toEqual({ amountMinorUnits: '120000', currency: 'EGP' });
  });

  it('rejects a malformed or reversed period', async () => {
    await http().get('/app/v1/account/statement?from=2026-13-01').set(H()).auth(alice, { type: 'bearer' }).expect(400);
    await http().get('/app/v1/account/statement?from=2026-12-01&to=2026-11-01').set(H()).auth(alice, { type: 'bearer' }).expect(400);
  });

  it("returns only the customer's own open invoices", async () => {
    const res = await http().get('/app/v1/account/open-invoices').set(H()).auth(alice, { type: 'bearer' }).expect(200);
    expect(res.body.map((i: { number: string }) => i.number)).toEqual(['INV-1']);
  });

  it('answers 502 source_unavailable when the source is down', async () => {
    fake.failNext(1);
    const res = await http().get('/app/v1/account/open-invoices').set(H()).auth(alice, { type: 'bearer' }).expect(502);
    expect(res.body).toMatchObject({ code: 'source_unavailable', retryable: true });
  });
});
