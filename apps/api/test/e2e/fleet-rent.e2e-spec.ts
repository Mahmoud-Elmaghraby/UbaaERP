import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { Kysely } from 'kysely';
import { createE2eApp } from './app';
import { authHeader, loginAs, type LoggedInSession } from './auth-helpers';
import { E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD } from './global-setup';
import { createTenantKyselyClient, type TenantDatabase } from '../../src/database/tenant/kysely-client';
import { localIsoDate } from '../../src/shared/time/local-date';
import { mustGetTestDatabaseUrl } from '../support/test-tenant';
import { serializeModuleToggles } from './module-toggle-lock';

/**
 * Light fleet, part 3a (migration 0162): a rented vehicle's rent contract makes one draft month per due date (none
 * twice), posting a month books Dr rent on the vehicle's cost centre / Cr payables naming the lessor, a change can't
 * rewrite a posted month, a pause skips months without catching up, voiding mirrors the entry, and the cost per
 * vehicle report reads it all back from the ledger.
 */
describe('Fleet: rent contracts and cost per vehicle (e2e)', () => {
  let app: INestApplication;
  let owner: LoggedInSession;
  let db: Kysely<TenantDatabase>;
  const schema = () => process.env.TEST_E2E_TENANT_SCHEMA as string;
  const toggleKeys = ['fleet', 'accounting'];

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
        .values({ feature_key: key, enabled: true })
        .onConflict((oc) => oc.column('feature_key').doUpdateSet({ enabled: true }))
        .execute();
    }
    owner = await loginAs(app, schema(), E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD);
  });

  const status = (code: number) => (r: request.Response) => {
    if (r.status !== code) throw new Error(`expected ${code}, got ${r.status}: ${JSON.stringify(r.body)}`);
  };

  async function waitForProcessed(eventType: string, entityId: string): Promise<void> {
    for (let i = 0; i < 60; i += 1) {
      const rows = await db.selectFrom('outbox_events').select(['status', 'payload']).where('event_type', '=', eventType).execute();
      const mine = rows.filter((r) => (r.payload as { entityId?: string }).entityId === entityId);
      if (mine.length > 0 && mine.every((r) => r.status === 'processed')) return;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error(`${eventType} for ${entityId} was not processed`);
  }

  async function entryLines(sourceType: string, sourceId: string) {
    return db
      .selectFrom('journal_entries as e')
      .innerJoin('journal_entry_lines as l', 'l.journal_entry_id', 'e.id')
      .innerJoin('chart_of_accounts as a', 'a.id', 'l.account_id')
      .select(['a.code', 'l.debit_amount', 'l.credit_amount', 'l.cost_center_id', 'l.supplier_id', 'e.branch_id'])
      .where('e.source_reference_type', '=', sourceType)
      .where('e.source_reference_id', '=', sourceId)
      .orderBy('l.debit_amount', 'desc')
      .execute();
  }

  /** `today` minus n months on the same day (clamped), as the contract counts. */
  function monthsAgo(n: number): string {
    const [y, m] = localIsoDate().split('-').map(Number) as [number, number];
    const d = new Date(Date.UTC(y, m - 1 - n, 1));
    return d.toISOString().slice(0, 10);
  }

  it('makes draft months, posts and voids them, guards changes, pauses without catching up, and reports the cost', async () => {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const s = Date.now().toString().slice(-6);
    const branches = (await request(server).get('/branches').set(...auth).expect(200)).body as { id: string; isMain: boolean }[];
    const hq = branches.find((b) => b.isMain)!.id;
    const lessor = (await request(server).post('/suppliers').set(...auth).send({ name: `مؤجر عربيات ${s}`, defaultCurrency: 'EGP' }).expect(status(201))).body.id as string;

    // An owned vehicle can't have a rent contract.
    const owned = (await request(server).post('/vehicles').set(...auth).send({ plateNumber: `م ل ${s}`, vehicleType: 'van', branchId: hq }).expect(status(201))).body.id as string;
    const refused = await request(server)
      .post('/vehicle-rent-contracts')
      .set(...auth)
      .send({ vehicleId: owned, supplierId: lessor, startDate: monthsAgo(2), monthlyAmountMinorUnits: '800000' })
      .expect(status(422));
    expect(refused.body.code).toBe('FLEET.RENT_VEHICLE_NOT_RENTED');

    const vehicle = (
      await request(server).post('/vehicles').set(...auth).send({ plateNumber: `ا ج ${s}`, vehicleType: 'van', branchId: hq, ownership: 'rented', odometer: 5000 }).expect(status(201))
    ).body as { id: string; costCenterId: string };

    // Started on the 1st two months ago: three months are due (two months ago, last month, this month).
    const contract = (
      await request(server)
        .post('/vehicle-rent-contracts')
        .set(...auth)
        .send({ vehicleId: vehicle.id, supplierId: lessor, startDate: monthsAgo(2), monthlyAmountMinorUnits: '800000', lessorReference: `عقد ${s}` })
        .expect(status(201))
    ).body as { id: string; number: string; autoPost: boolean; status: string };
    expect(contract).toMatchObject({ autoPost: false, status: 'active' });
    const second = await request(server)
      .post('/vehicle-rent-contracts')
      .set(...auth)
      .send({ vehicleId: vehicle.id, supplierId: lessor, startDate: monthsAgo(1), monthlyAmountMinorUnits: '1' })
      .expect(status(422));
    expect(second.body.code).toBe('FLEET.RENT_CONTRACT_OPEN');

    const gen = (await request(server).post('/vehicle-rent-contracts/generate').set(...auth).expect(status(201))).body;
    expect(gen.made).toBeGreaterThanOrEqual(3);
    // Idempotent: nothing more for this contract on a second run.
    await request(server).post('/vehicle-rent-contracts/generate').set(...auth).expect(status(201));
    const months = () =>
      request(server)
        .get('/vehicle-rent-charges')
        .query({ contractId: contract.id })
        .set(...auth)
        .expect(200)
        .then((r) => (r.body as { id: string; number: string; dueDate: string; status: string; amount: { amountMinorUnits: string } }[]).sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.number.localeCompare(b.number)));
    let list = await months();
    expect(list.map((m) => m.dueDate)).toEqual([monthsAgo(2), monthsAgo(1), monthsAgo(0)]);
    expect(list.every((m) => m.status === 'draft' && m.amount.amountMinorUnits === '800000')).toBe(true);

    // The first month: a part month edited by the reviewer, then posted.
    await request(server).patch(`/vehicle-rent-charges/${list[0]!.id}`).set(...auth).send({ amountMinorUnits: '400000', notes: 'نص شهر' }).expect(status(200));
    const posted = (await request(server).post('/vehicle-rent-charges/post').set(...auth).send({ ids: [list[0]!.id, list[1]!.id] }).expect(status(201))).body;
    expect(posted.map((m: { status: string }) => m.status)).toEqual(['posted', 'posted']);
    await waitForProcessed('fleet.cost.posted', list[0]!.id);
    const entry = await entryLines('fleet_rent_charge', list[0]!.id);
    expect(entry).toEqual([
      expect.objectContaining({ code: '522', debit_amount: '400000', cost_center_id: vehicle.costCenterId, branch_id: hq }),
      expect.objectContaining({ credit_amount: '400000', supplier_id: lessor }),
    ]);

    // A new amount from last month is refused (posted); from this month it re-prices this month's draft.
    const early = await request(server).post(`/vehicle-rent-contracts/${contract.id}/changes`).set(...auth).send({ kind: 'amount_changed', effectiveDate: monthsAgo(1), amountMinorUnits: '900000' }).expect(status(422));
    expect(early.body.code).toBe('FLEET.RENT_ALREADY_CHARGED');
    await request(server).post(`/vehicle-rent-contracts/${contract.id}/changes`).set(...auth).send({ kind: 'amount_changed', effectiveDate: monthsAgo(0), amountMinorUnits: '900000' }).expect(status(201));
    list = await months();
    expect(list[2]!.amount.amountMinorUnits).toBe('900000');

    // Pausing from this month drops this month's draft; resuming after its due date does not bring it back.
    await request(server).post(`/vehicle-rent-contracts/${contract.id}/changes`).set(...auth).send({ kind: 'paused', effectiveDate: monthsAgo(0) }).expect(status(201));
    list = await months();
    expect(list).toHaveLength(2);
    const resumed = (await request(server).post(`/vehicle-rent-contracts/${contract.id}/changes`).set(...auth).send({ kind: 'resumed', effectiveDate: monthsAgo(0).slice(0, 8) + '02' }).expect(status(201))).body;
    expect(resumed.status).toBe('active');
    await request(server).post('/vehicle-rent-contracts/generate').set(...auth).expect(status(201));
    list = await months();
    expect(list.map((m) => m.dueDate)).toEqual([monthsAgo(2), monthsAgo(1)]);

    // The cost report reads the posted rent from the ledger on the vehicle's cost centre.
    const report = (
      await request(server).get('/fleet-cost-report').query({ from: monthsAgo(2), to: localIsoDate(), vehicleId: vehicle.id }).set(...auth).expect(status(200))
    ).body as { rows: { costs: Record<string, string>; totalMinorUnits: string }[] };
    await waitForProcessed('fleet.cost.posted', list[1]!.id);
    const report2 = (
      await request(server).get('/fleet-cost-report').query({ from: monthsAgo(2), to: localIsoDate(), vehicleId: vehicle.id }).set(...auth).expect(status(200))
    ).body as { rows: { costs: Record<string, string>; totalMinorUnits: string }[] };
    expect(report.rows).toHaveLength(1);
    expect(report2.rows[0]!.costs.rent).toBe('1200000');
    expect(report2.rows[0]!.totalMinorUnits).toBe('1200000');

    // Voiding the second month mirrors its entry; the report nets it out.
    await request(server).post(`/vehicle-rent-charges/${list[1]!.id}/void`).set(...auth).send({ reason: 'غلط في الشهر' }).expect(status(201));
    await waitForProcessed('fleet.cost.voided', list[1]!.id);
    const report3 = (
      await request(server).get('/fleet-cost-report').query({ from: monthsAgo(2), to: localIsoDate(), vehicleId: vehicle.id }).set(...auth).expect(status(200))
    ).body as { rows: { costs: Record<string, string> }[] };
    expect(report3.rows[0]!.costs.rent).toBe('400000');

    // W8: the voided month is made again by hand — a new draft at the contract's amount for that month, naming it.
    const voided = list[1]!;
    const redone = (await request(server).post(`/vehicle-rent-charges/${voided.id}/redo`).set(...auth).expect(status(201))).body;
    expect(redone).toMatchObject({ status: 'draft', dueDate: monthsAgo(1), amount: { amountMinorUnits: '800000' }, replacesNumber: voided.number, replacedByNumber: null });
    expect(redone.number).not.toBe(voided.number);
    const again = await request(server).post(`/vehicle-rent-charges/${voided.id}/redo`).set(...auth).expect(status(422));
    expect(again.body.code).toBe('FLEET.RENT_MONTH_ALREADY_REDONE');
    const notVoided = await request(server).post(`/vehicle-rent-charges/${list[0]!.id}/redo`).set(...auth).expect(status(422));
    expect(notVoided.body.code).toBe('FLEET.RENT_CHARGE_NOT_REDOABLE');
    // The schedule still never makes it on its own; the voided month now names its replacement.
    await request(server).post('/vehicle-rent-contracts/generate').set(...auth).expect(status(201));
    const withRedo = await months();
    expect(withRedo.map((m) => [m.dueDate, m.status])).toEqual([
      [monthsAgo(2), 'posted'],
      [monthsAgo(1), 'voided'],
      [monthsAgo(1), 'draft'],
    ]);
    expect((withRedo[1] as unknown as { replacedByNumber: string }).replacedByNumber).toBe(redone.number);
    await request(server).post('/vehicle-rent-charges/post').set(...auth).send({ ids: [redone.id] }).expect(status(201));
    await waitForProcessed('fleet.cost.posted', redone.id);
    const report4 = (
      await request(server).get('/fleet-cost-report').query({ from: monthsAgo(2), to: localIsoDate(), vehicleId: vehicle.id }).set(...auth).expect(status(200))
    ).body as { rows: { costs: Record<string, string> }[] };
    expect(report4.rows[0]!.costs.rent).toBe('1200000');

    // The return ends the contract; nothing more is made.
    const resumeDay = monthsAgo(0).slice(0, 8) + '02';
    const returnDay = localIsoDate() > resumeDay ? localIsoDate() : resumeDay;
    const ended = (await request(server).post(`/vehicle-rent-contracts/${contract.id}/changes`).set(...auth).send({ kind: 'ended', effectiveDate: returnDay }).expect(status(201))).body;
    expect(ended).toMatchObject({ status: 'ended', returnDate: returnDay, nextDueDate: null });
    const detail = (await request(server).get(`/vehicle-rent-contracts/${contract.id}`).set(...auth).expect(200)).body as { events: { kind: string }[] };
    expect(detail.events.map((e) => e.kind)).toEqual(['created', 'amount_changed', 'paused', 'resumed', 'ended']);
  });
});
