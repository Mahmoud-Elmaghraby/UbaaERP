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
 * Cheque corrections (gap #46, migration 0156): a collection / clearing undone, a bounced cheque re-presented, our
 * issued cheque bounced, a cheque's details fixed — each kept in the cheque's history, moving the bank balance and the
 * party statement on its own date, and booked as its own journal entry.
 */
describe('Cheque corrections (e2e)', () => {
  let app: INestApplication;
  let owner: LoggedInSession;
  let db: Kysely<TenantDatabase>;
  const schema = () => process.env.TEST_E2E_TENANT_SCHEMA as string;
  const egp = (minor: string) => ({ amountMinorUnits: minor, currency: 'EGP' });
  const today = new Date().toISOString().slice(0, 10);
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

  serializeModuleToggles(() => db, ['cheques']);
  beforeEach(async () => {
    await db
      .insertInto('tenant_feature_toggles')
      .values({ feature_key: 'cheques', enabled: true })
      .onConflict((oc) => oc.column('feature_key').doUpdateSet({ enabled: true }))
      .execute();
    owner = await loginAs(app, schema(), E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD);
  });

  async function waitForOutbox(entityId: string): Promise<void> {
    for (let i = 0; i < 40; i += 1) {
      const rows = await db.selectFrom('outbox_events').select(['status', 'payload']).execute();
      const mine = rows.filter((r) => (r.payload as { entityId?: string }).entityId === entityId);
      if (mine.length > 0 && mine.every((r) => r.status === 'processed')) return;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error(`outbox events of ${entityId} were not processed`);
  }

  const balanceOf = async (treasuryId: string) =>
    (await request(app.getHttpServer()).get(`/treasuries/${treasuryId}`).set(...authHeader(owner)).expect(200)).body.balance.amountMinorUnits as string;

  it('received: collect → undo → collect again; bounce → re-present; details fixed while in hand', async () => {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const s = Date.now().toString().slice(-7);
    const bank = (await request(server).post('/treasuries').set(...auth).send({ code: `CB-${s}`, name: `بنك شيكات ${s}`, kind: 'bank', currency: 'EGP' }).expect(201)).body.id as string;
    const customer = (await request(server).post('/customers').set(...auth).send({ name: `عميل شيكات ${s}`, defaultCurrency: 'EGP' }).expect(201)).body.id as string;
    const receive = async (number: string) => {
      const created = await request(server)
        .post('/payments-received')
        .set(...auth)
        .send({ customerId: customer, amount: egp('500000'), paymentMethod: 'check', paymentDate: today, cheque: { number, bank: 'CIB', dueDate: today } })
        .expect(status(201));
      await request(server).post(`/payments-received/${created.body.id}/post`).set(...auth).expect(status(201));
      return created.body.id as string;
    };
    const correct = (path: string, body: Record<string, unknown> = { reason: 'تسجيل بالغلط', date: today }) =>
      request(server).post(path).set(...auth).send(body);

    // 1. Collect, undo the collection, collect again: the bank shows all three steps; the balance ends at one cheque.
    const first = await receive(`A-${s}`);
    await correct(`/cheques/received/${first}/collect`, { treasuryId: bank, date: today }).expect(status(204));
    expect(await balanceOf(bank)).toBe('500000');
    await correct(`/cheques/received/${first}/undo-collection`, { date: today }).expect(400); // a reason is required
    await correct(`/cheques/received/${first}/undo-collection`).expect(status(204));
    expect(await balanceOf(bank)).toBe('0');
    const wrong = await correct(`/cheques/received/${first}/undo-collection`).expect(422);
    expect(wrong.body.code).toBe('CHEQUE.WRONG_STATUS');
    await correct(`/cheques/received/${first}/collect`, { treasuryId: bank, date: today }).expect(status(204));
    expect(await balanceOf(bank)).toBe('500000');
    const statement = (await request(server).get(`/treasuries/${bank}/statement`).set(...auth).expect(200)).body as { rows: { kind: string }[] };
    expect(statement.rows.map((r) => r.kind).filter((k) => k !== 'opening_balance')).toEqual(['payment_received', 'cheque_collection_reversed', 'payment_received']);
    const history = (await request(server).get(`/cheques/received/${first}/history`).set(...auth).expect(200)).body as { action: string }[];
    expect(history.map((h) => h.action)).toEqual(['collected', 'collection_reversed', 'collected']);

    // Each step is its own journal entry, keyed by its event.
    await waitForOutbox(first);
    const entries = await db.selectFrom('journal_entries').select('source_reference_type').where('source_reference_id', '=', first).execute();
    const types = entries.map((e) => e.source_reference_type!.split(':')[0]).sort();
    expect(types).toEqual(['cheque_collected', 'cheque_collected', 'cheque_collected_reversal', 'payment_received']);

    // 2. Bounce and re-present: the customer owes it, then not; both steps stay on the statement.
    const second = await receive(`B-${s}`);
    await correct(`/cheques/received/${second}/bounce`, { date: today }).expect(status(204));
    await correct(`/cheques/received/${second}/represent`).expect(status(204));
    const cheque = (await request(server).get(`/cheques/received?customerId=${customer}`).set(...auth).expect(200)).body as { id: string; status: string }[];
    expect(cheque.find((c) => c.id === second)!.status).toBe('in_hand');
    const customerStatement = (await request(server).get(`/customers/${customer}/statement`).set(...auth).expect(200)).body as {
      rows: { kind: string }[];
      closingBalance: { amountMinorUnits: string };
    };
    expect(customerStatement.rows.map((r) => r.kind)).toEqual(expect.arrayContaining(['cheque_bounced', 'cheque_represented']));
    expect(customerStatement.closingBalance.amountMinorUnits).toBe('-1000000'); // two cheques received on account
    await waitForOutbox(second);
    const secondTypes = (await db.selectFrom('journal_entries').select('source_reference_type').where('source_reference_id', '=', second).execute())
      .map((e) => e.source_reference_type!.split(':')[0])
      .sort();
    expect(secondTypes).toEqual(['cheque_bounced', 'cheque_bounced_reversal', 'payment_received']);

    // 3. Details while in hand: audited, kept in the history; refused once collected.
    await request(server).patch(`/cheques/received/${second}/details`).set(...auth).send({ number: `B2-${s}`, dueDate: '2027-01-15' }).expect(status(204));
    const afterEdit = (await request(server).get(`/cheques/received/${second}/history`).set(...auth).expect(200)).body as { action: string; details: Record<string, unknown> | null }[];
    expect(afterEdit.at(-1)).toMatchObject({ action: 'details_changed', details: { number: { from: `B-${s}`, to: `B2-${s}` }, dueDate: { to: '2027-01-15' } } });
    await request(server).patch(`/cheques/received/${first}/details`).set(...auth).send({ number: 'X' }).expect(422);
  });

  it('issued: clear → undo; bounce reopens the payable; a cleared cheque cannot bounce', async () => {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const s = Date.now().toString().slice(-7);
    const bank = (
      await request(server)
        .post('/treasuries')
        .set(...auth)
        .send({ code: `IB-${s}`, name: `بنك صادر ${s}`, kind: 'bank', currency: 'EGP', openingBalanceMinorUnits: '1000000', openingBalanceDate: '2026-01-01' })
        .expect(201)
    ).body.id as string;
    const supplier = (await request(server).post('/suppliers').set(...auth).send({ name: `مورد شيكات ${s}`, defaultCurrency: 'EGP' }).expect(201)).body.id as string;
    const pay = async (number: string) => {
      const created = await request(server)
        .post('/supplier-payments')
        .set(...auth)
        .send({ supplierId: supplier, amount: egp('300000'), paymentMethod: 'check', paymentDate: today, treasuryId: bank, cheque: { number, dueDate: today } })
        .expect(status(201));
      await request(server).post(`/supplier-payments/${created.body.id}/post`).set(...auth).expect(status(201));
      return created.body.id as string;
    };
    const act = (path: string, body: Record<string, unknown> = { reason: 'البنك رفض', date: today }) => request(server).post(path).set(...auth).send(body);

    const first = await pay(`I-${s}`);
    await act(`/supplier-payments/${first}/clear-cheque`, { date: today }).expect(status(204));
    expect(await balanceOf(bank)).toBe('700000');
    const refused = await act(`/supplier-payments/${first}/bounce-cheque`).expect(422);
    expect(refused.body.code).toBe('CHEQUE.WRONG_STATUS');
    await act(`/supplier-payments/${first}/undo-clear-cheque`).expect(status(204));
    expect(await balanceOf(bank)).toBe('1000000');

    // The uncleared cheque bounces: the payment stops counting, the supplier is owed again.
    await act(`/supplier-payments/${first}/bounce-cheque`).expect(status(204));
    const payment = (await request(server).get(`/supplier-payments/${first}`).set(...auth).expect(200)).body as { status: string };
    expect(payment.status).toBe('bounced');
    const statement = (await request(server).get(`/suppliers/${supplier}/statement`).set(...auth).expect(200)).body as {
      rows: { kind: string }[];
      closingBalance: { amountMinorUnits: string };
    };
    expect(statement.rows.map((r) => r.kind)).toEqual(expect.arrayContaining(['supplier_payment', 'issued_cheque_bounced']));
    expect(statement.closingBalance.amountMinorUnits).toBe('0');
    const history = (await request(server).get(`/supplier-payments/${first}/cheque-history`).set(...auth).expect(200)).body as { action: string }[];
    expect(history.map((h) => h.action)).toEqual(['cleared', 'clearing_reversed', 'bounced']);
    await waitForOutbox(first);
    const types = (await db.selectFrom('journal_entries').select('source_reference_type').where('source_reference_id', '=', first).execute())
      .map((e) => e.source_reference_type!.split(':')[0])
      .sort();
    expect(types).toEqual(['cheque_cleared', 'cheque_cleared_reversal', 'cheque_issued_bounced', 'supplier_payment']);
  });
});
