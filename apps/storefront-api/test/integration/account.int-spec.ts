import type { PrintResponseDto } from '@erp-platform/contracts';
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

const dto = (minor: number) => ({ amountMinorUnits: String(minor), currency: 'EGP' });

function printedInvoice(number: string): PrintResponseDto {
  return {
    document: {
      documentType: 'sales_invoice', id: number, title: 'فاتورة مبيعات', number, status: 'posted', statusLabel: 'مرحّلة',
      date: '2026-11-03', dueDate: '2026-11-10', currency: 'EGP',
      company: { name: 'Alomda', address: null, taxRegistrationNumber: null, commercialRegister: null, phone: null, email: null, website: null, logoUrl: null },
      party: { roleLabel: 'العميل', name: 'Alice' },
      fields: [],
      lines: [{ description: 'Bar', quantity: 10, unit: 'carton', unitPrice: dto(10_000), amount: dto(100_000) }],
      totals: { totalAmount: dto(100_000) },
      notes: null,
      paperSizes: ['a4'],
    },
    template: {
      paperSize: 'a4', title: null, showLogo: true, accentColor: '#0f77c8', showSku: true, showUnit: true, showTaxDetails: true,
      showAmountInWords: true, showSignatures: true, headerNote: null, termsText: null, footerText: null,
    },
  };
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
  fake.openInvoices.set('src-alice', [{ sourceInvoiceId: 'inv-1', number: 'INV-1', invoiceDate: '2026-11-03', dueDate: '2026-11-10', total: egp(100_000), outstanding: egp(100_000), overdueDays: 32 }]);
  fake.openInvoices.set('src-bob', [{ sourceInvoiceId: 'bob-1', number: 'BOB-1', invoiceDate: null, dueDate: null, total: egp(1), outstanding: egp(1), overdueDays: 0 }]);
  fake.invoiceDocuments.set('inv-1', { sourceCustomerId: 'src-alice', printed: printedInvoice('INV-1') });
  fake.invoiceDocuments.set('bob-1', { sourceCustomerId: 'src-bob', printed: printedInvoice('BOB-1') });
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
    expect(res.body.map((i: { id: string; number: string }) => [i.id, i.number])).toEqual([['inv-1', 'INV-1']]);
  });

  it("opens the customer's own invoice as the source prints it, never another's", async () => {
    const res = await http().get('/app/v1/account/invoices/inv-1').set(H()).auth(alice, { type: 'bearer' }).expect(200);
    expect(res.body.document).toMatchObject({ documentType: 'sales_invoice', number: 'INV-1', totals: { totalAmount: { amountMinorUnits: '100000' } } });
    expect(res.body.template).toMatchObject({ accentColor: '#0f77c8' });
    const other = await http().get('/app/v1/account/invoices/bob-1').set(H()).auth(alice, { type: 'bearer' }).expect(404);
    expect(other.body.code).toBe('invoice_not_found');
    await http().get(`/app/v1/account/invoices/${'x'.repeat(101)}`).set(H()).auth(alice, { type: 'bearer' }).expect(400);
  });

  it('answers 502 source_unavailable when the source is down', async () => {
    fake.failNext(1);
    const res = await http().get('/app/v1/account/open-invoices').set(H()).auth(alice, { type: 'bearer' }).expect(502);
    expect(res.body).toMatchObject({ code: 'source_unavailable', retryable: true });
  });
});
