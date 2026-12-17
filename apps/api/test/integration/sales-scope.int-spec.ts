import { randomUUID } from 'node:crypto';
import type { CallHandler, ExecutionContext } from '@nestjs/common';
import type { Kysely } from 'kysely';
import { firstValueFrom, of } from 'rxjs';
import type { TenantDatabase } from '../../src/database/tenant/kysely-client';
import type { JwtAccessPayload } from '../../src/shared/auth/jwt-payload.type';
import { SalesScopeInterceptor } from '../../src/shared/sales-scope/sales-scope.interceptor';
import { isSalesScopeLimited } from '../../src/shared/sales-scope/sales-scope';
import type { TenantConnectionManager } from '../../src/shared/tenancy/tenant-connection-manager';
import { openIntegrationDb, uniqueSuffix } from './tenant-db';

/**
 * Gap #61: a rep without 'sales.view_all' reaches only their own customers and sales documents —
 * their rep's customers, documents on their rep, and documents of their customers.
 */
describe('SalesScopeInterceptor — reps’ own records (integration, real Postgres)', () => {
  let db: Kysely<TenantDatabase>;
  let interceptor: SalesScopeInterceptor;
  let repA: string;
  let repB: string;
  let customerA: string;
  let customerB: string;
  let invoiceA: string;
  let invoiceB: string;
  let invoiceBOnRepA: string;
  let orderB: string;
  let paymentA: string;
  let paymentB: string;

  /** The user linked to each rep: the interceptor reads a user's rep from the database on every request (gap #114). */
  const userOfRep = new Map<string, string>();

  async function createRep(): Promise<string> {
    const id = randomUUID();
    const userId = randomUUID();
    const suffix = uniqueSuffix();
    const role = await db.selectFrom('roles').select('id').executeTakeFirstOrThrow();
    await db
      .insertInto('users')
      .values({ id: userId, email: `rep-${suffix}@x.test`, full_name: `Rep user ${suffix}`, password_hash: 'x', role_id: role.id, is_active: true } as never)
      .execute();
    await db.insertInto('sales_reps').values({ id, code: `REP-${suffix}`, name: `Rep ${suffix}`, phone: null, user_id: userId }).execute();
    userOfRep.set(id, userId);
    return id;
  }

  async function createCustomer(repId: string): Promise<string> {
    const id = randomUUID();
    const suffix = uniqueSuffix();
    await db
      .insertInto('customers')
      .values({
        id,
        name: `Customer ${suffix}`,
        code: `C-${suffix}`,
        customer_type: 'business',
        contact_person: null,
        email: null,
        phone: null,
        address: null,
        tax_number: null,
        withholding_tax_rule_id: null,
        default_currency: 'EGP',
        payment_terms_days: null,
        notes: null,
        is_active: true,
        is_system_default: false,
        custom_fields: '{}',
        opening_balance_currency: null,
        opening_balance_date: null,
        sales_rep_id: repId,
      })
      .execute();
    return id;
  }

  async function createOrderAndInvoice(customerId: string, repId: string): Promise<{ orderId: string; invoiceId: string }> {
    const orderId = randomUUID();
    const suffix = uniqueSuffix();
    await db
      .insertInto('sales_orders')
      .values({
        id: orderId,
        so_number: `SO-${suffix}`,
        customer_id: customerId,
        source_quotation_id: null,
        status: 'confirmed',
        currency: 'EGP',
        discount_type: null,
        discount_percentage: null,
        discount_fixed_amount: null,
        notes: null,
        custom_fields: '{}',
        branch_id: null,
        sales_rep_id: repId,
      })
      .execute();
    const invoiceId = randomUUID();
    await db
      .insertInto('sales_invoices')
      .values({
        id: invoiceId,
        invoice_number: `INV-${suffix}`,
        sales_order_id: orderId,
        status: 'draft',
        invoice_date: '2026-11-28',
        due_date: null,
        notes: null,
        custom_fields: '{}',
        sales_channel_id: null,
        external_reference: null,
        branch_id: null,
        sales_rep_id: repId,
      })
      .execute();
    return { orderId, invoiceId };
  }

  async function createPayment(customerId: string, collectedByRepId: string | null = null): Promise<string> {
    const id = randomUUID();
    await db
      .insertInto('payments_received')
      .values({
        id,
        payment_number: `PR-${uniqueSuffix()}`,
        customer_id: customerId,
        status: 'draft',
        payment_date: '2026-11-28',
        payment_method: 'cash',
        reference_number: null,
        amount_amount: '100',
        amount_currency: 'EGP',
        notes: null,
        custom_fields: '{}',
        pos_session_id: null,
        treasury_id: null,
        branch_id: null,
        collected_by_rep_id: collectedByRepId,
      })
      .execute();
    return id;
  }

  function call(method: string, path: string, options: { body?: unknown; query?: Record<string, unknown>; result?: unknown; repId?: string | null } = {}) {
    const repId = options.repId === undefined ? repA : options.repId;
    const user = {
      // A user with no rep is one linked to none.
      sub: (repId && userOfRep.get(repId)) ?? randomUUID(),
      schema: 'test',
      salesScope: { repId },
    } as unknown as JwtAccessPayload;
    const request = { user, method, path, body: options.body, query: options.query ?? {} };
    const context = { getType: () => 'http', switchToHttp: () => ({ getRequest: () => request }) } as unknown as ExecutionContext;
    const next: CallHandler = { handle: () => of(options.result ?? { ok: true }) };
    return { request, result: firstValueFrom(interceptor.intercept(context, next)) };
  }

  const denied = { response: { code: 'SALES.SCOPE_DENIED' } };

  beforeAll(async () => {
    db = openIntegrationDb();
    interceptor = new SalesScopeInterceptor({ getClient: () => db } as unknown as TenantConnectionManager);
    repA = await createRep();
    repB = await createRep();
    customerA = await createCustomer(repA);
    customerB = await createCustomer(repB);
    ({ invoiceId: invoiceA } = await createOrderAndInvoice(customerA, repA));
    ({ invoiceId: invoiceB, orderId: orderB } = await createOrderAndInvoice(customerB, repB));
    // Rep B's customer, but the sale counts for rep A.
    ({ invoiceId: invoiceBOnRepA } = await createOrderAndInvoice(customerB, repA));
    paymentA = await createPayment(customerA);
    paymentB = await createPayment(customerB);
  });

  afterAll(async () => {
    await db.destroy();
  });

  it('who is limited: sales work without sales.view_all; never an Owner or a delivery-only storekeeper', () => {
    expect(isSalesScopeLimited(['sales.view', 'sales.create'], false)).toBe(true);
    expect(isSalesScopeLimited(['sales.view', 'sales.view_all'], false)).toBe(false);
    expect(isSalesScopeLimited(['sales.view'], true)).toBe(false);
    expect(isSalesScopeLimited(['sales.deliveries.view', 'sales.deliveries.confirm'], false)).toBe(false);
    expect(isSalesScopeLimited(['accounting.manage'], false)).toBe(false);
  });

  it('opens own invoices, and those on their rep for another rep’s customer; refuses others', async () => {
    await expect(call('GET', `/sales-invoices/${invoiceA}`).result).resolves.toEqual({ ok: true });
    await expect(call('GET', `/sales-invoices/${invoiceBOnRepA}`).result).resolves.toEqual({ ok: true });
    await expect(call('GET', `/sales-invoices/${invoiceB}`).result).rejects.toMatchObject(denied);
    await expect(call('POST', `/sales-invoices/${invoiceB}/post`).result).rejects.toMatchObject(denied);
    await expect(call('GET', `/print/sales_invoice/${invoiceB}`).result).rejects.toMatchObject(denied);
  });

  it('customers, receipts and cheques: own customers only', async () => {
    await expect(call('GET', `/customers/${customerA}/statement`).result).resolves.toEqual({ ok: true });
    await expect(call('GET', `/customers/${customerB}`).result).rejects.toMatchObject(denied);
    await expect(call('GET', `/payments-received/${paymentA}`).result).resolves.toEqual({ ok: true });
    await expect(call('GET', `/payments-received/${paymentB}`).result).rejects.toMatchObject(denied);
    await expect(call('POST', `/cheques/received/${paymentB}/collect`).result).rejects.toMatchObject(denied);
  });

  it('a receipt the rep collected for another rep’s customer is theirs too (gap #95)', async () => {
    const collected = await createPayment(customerB, repA);
    await expect(call('GET', `/payments-received/${collected}`).result).resolves.toEqual({ ok: true });
    await expect(call('GET', `/payments-received/${collected}`, { repId: repB }).result).resolves.toEqual({ ok: true });
    const list = call('GET', '/payments-received', { result: [{ id: paymentA }, { id: paymentB }, { id: collected }] });
    await expect(list.result).resolves.toEqual([{ id: paymentA }, { id: collected }]);
  });

  it('a request naming another rep’s customer or order is refused', async () => {
    await expect(call('POST', '/payments-received', { body: { customerId: customerB } }).result).rejects.toMatchObject(denied);
    await expect(call('POST', '/quotations', { body: { customerId: customerA } }).result).resolves.toEqual({ ok: true });
    await expect(call('GET', '/deliveries', { query: { salesOrderId: orderB }, result: [] }).result).rejects.toMatchObject(denied);
  });

  it('a new customer / invoice goes on the user’s rep; moving one to another rep is refused', async () => {
    const created = call('POST', '/customers', { body: { name: 'x', salesRepId: repB } });
    await created.result;
    expect((created.request.body as { salesRepId: string }).salesRepId).toBe(repA);
    await expect(call('PATCH', `/customers/${customerA}`, { body: { salesRepId: repB } }).result).rejects.toMatchObject(denied);
    await expect(call('POST', '/customers', { body: { name: 'x' }, repId: null }).result).rejects.toMatchObject({
      response: { code: 'SALES.SCOPE_NO_REP' },
    });
    await expect(call('POST', '/customers/import', { body: { rows: [] } }).result).rejects.toMatchObject(denied);
  });

  it('lists keep own rows only; customer balances are re-totalled', async () => {
    const list = call('GET', '/sales-invoices', { result: [{ id: invoiceA }, { id: invoiceB }, { id: invoiceBOnRepA }] });
    await expect(list.result).resolves.toEqual([{ id: invoiceA }, { id: invoiceBOnRepA }]);

    const money = (minor: string) => ({ amountMinorUnits: minor, currency: 'EGP' });
    const bucket = (minor: string) => ({ current: money(minor), days1To30: money('0'), days31To60: money('0'), days61To90: money('0'), over90: money('0'), total: money(minor), unappliedCredit: money('0') });
    const report = {
      partyKind: 'customer',
      rows: [
        { partyId: customerA, balance: money('1500'), aging: bucket('1500') },
        { partyId: customerB, balance: money('700'), aging: bucket('700') },
      ],
      totals: { ...bucket('2200'), balance: money('2200') },
    };
    const balances = (await call('GET', '/customer-balances', { result: report }).result) as typeof report;
    expect(balances.rows.map((row) => row.partyId)).toEqual([customerA]);
    expect(balances.totals.balance.amountMinorUnits).toBe('1500');
    expect(balances.totals.current.amountMinorUnits).toBe('1500');
  });

  it('the sales analysis is forced to the user’s rep', async () => {
    const analysis = call('GET', '/sales-reports/analysis', { query: { salesRepId: repB }, result: {} });
    await analysis.result;
    expect(analysis.request.query.salesRepId).toBe(repA);
  });

  it('a limited user with no rep owns nothing', async () => {
    await expect(call('GET', `/sales-invoices/${invoiceA}`, { repId: null }).result).rejects.toMatchObject(denied);
    await expect(call('GET', '/sales-invoices', { repId: null, result: [{ id: invoiceA }] }).result).resolves.toEqual([]);
  });

  it('an unknown id falls through to the handler (404 there)', async () => {
    await expect(call('GET', `/sales-invoices/${randomUUID()}`).result).resolves.toEqual({ ok: true });
  });
});
