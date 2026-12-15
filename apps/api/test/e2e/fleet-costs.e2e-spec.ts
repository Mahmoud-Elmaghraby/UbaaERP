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
 * Light fleet, part 2 (migration 0161): fuel paid from the driver's custody (treasury balance + an entry on the
 * vehicle's cost centre), fill-ups on a station's account → the station's bill → the station's supplier balance,
 * a paid maintenance record and renewal, and every void posting its mirror.
 */
describe('Fleet: fuel, station bills and paid maintenance (e2e)', () => {
  let app: INestApplication;
  let owner: LoggedInSession;
  let db: Kysely<TenantDatabase>;
  const schema = () => process.env.TEST_E2E_TENANT_SCHEMA as string;
  const toggleKeys = ['fleet', 'hr', 'accounting'];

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
    for (const key of toggleKeys) await setToggle(key, true);
    owner = await loginAs(app, schema(), E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD);
  });

  async function setToggle(key: string, enabled: boolean): Promise<void> {
    await db
      .insertInto('tenant_feature_toggles')
      .values({ feature_key: key, enabled })
      .onConflict((oc) => oc.column('feature_key').doUpdateSet({ enabled }))
      .execute();
  }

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

  async function balance(treasuryId: string): Promise<number> {
    const res = await request(app.getHttpServer()).get(`/treasuries/${treasuryId}/statement`).set(...authHeader(owner)).expect(status(200));
    return Number(res.body.closingBalanceMinorUnits ?? res.body.closingBalance?.amountMinorUnits);
  }

  async function entryLines(sourceType: string, sourceId: string) {
    return db
      .selectFrom('journal_entries as e')
      .innerJoin('journal_entry_lines as l', 'l.journal_entry_id', 'e.id')
      .innerJoin('chart_of_accounts as a', 'a.id', 'l.account_id')
      .select(['a.code', 'l.debit_amount', 'l.credit_amount', 'l.cost_center_id', 'l.supplier_id', 'e.status'])
      .where('e.source_reference_type', '=', sourceType)
      .where('e.source_reference_id', '=', sourceId)
      .orderBy('l.debit_amount', 'desc')
      .execute();
  }

  async function supplierBalance(supplierId: string): Promise<string> {
    const res = await request(app.getHttpServer()).get(`/suppliers/${supplierId}/statement`).set(...authHeader(owner)).expect(status(200));
    return (res.body as { closingBalance: { amountMinorUnits: string } }).closingBalance.amountMinorUnits;
  }

  it('fuel from the driver’s custody, a station’s fill-ups billed on its account, paid maintenance and renewal — each void mirrored', async () => {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const s = Date.now().toString().slice(-6);
    const today = localIsoDate();
    const branches = (await request(server).get('/branches').set(...auth).expect(200)).body as { id: string; isMain: boolean }[];
    const hq = branches.find((b) => b.isMain)!.id;

    // The driver (an employee) with his custody; the vehicle with its own cost centre.
    const department = (await request(server).post('/hr/departments').set(...auth).send({ name: `حركة ${s}` }).expect(status(201))).body.id as string;
    const driver = (
      await request(server)
        .post('/hr/employees')
        .set(...auth)
        .send({ fullName: `سواق تفويل ${s}`, hireDate: '2020-01-01', departmentId: department, attendanceTracked: false })
        .expect(status(201))
    ).body.id as string;
    const custody = (
      await request(server)
        .post('/treasuries')
        .set(...auth)
        .send({ code: `CU-${s}`, name: `عهدة سواق ${s}`, kind: 'custody', currency: 'EGP', branchId: hq, employeeId: driver })
        .expect(status(201))
    ).body.id as string;
    // No account chosen: the custody takes the one the custodies share — the template's «عهد الموظفين» (1110, 0166)
    // unless another custody already uses one — never 117, the employee-advances mapping.
    const custodyRow = await db.selectFrom('treasuries').select('chart_of_account_id').where('id', '=', custody).executeTakeFirstOrThrow();
    const advances = (await db.selectFrom('chart_of_accounts').select('id').where('code', '=', '117').executeTakeFirstOrThrow()).id;
    expect(custodyRow.chart_of_account_id).toEqual(expect.any(String));
    expect(custodyRow.chart_of_account_id).not.toBe(advances);
    const vehicle = (
      await request(server)
        .post('/vehicles')
        .set(...auth)
        .send({ plateNumber: `ف ل ${s}`, vehicleType: 'van', branchId: hq, odometer: 20000, driverEmployeeId: driver })
        .expect(status(201))
    ).body as { id: string; costCenterId: string };
    const settings = (await request(server).get('/fleet-settings').set(...auth).expect(200)).body as { fuelCategoryId: string | null };
    expect(settings.fuelCategoryId).toBeTruthy();

    // ── fuel from the custody: defaults, the posting, km per litre ──
    const defaults = (await request(server).get(`/vehicle-fuel-logs/defaults/${vehicle.id}`).set(...auth).expect(200)).body;
    expect(defaults).toMatchObject({ driverEmployeeId: driver, treasuryId: custody, odometer: 20000 });
    const fill1 = (
      await request(server)
        .post('/vehicle-fuel-logs')
        .set(...auth)
        .send({ vehicleId: vehicle.id, fuelDate: today, liters: 40, amountMinorUnits: '60000', odometer: 20400, stationName: 'وطنية', treasuryId: custody })
        .expect(status(201))
    ).body;
    expect(fill1).toMatchObject({ paymentMethod: 'treasury', driverEmployeeId: driver, distanceKm: null });
    // The custody goes negative: the driver paid from his pocket (as with an expense voucher from a custody).
    expect(await balance(custody)).toBe(-60000);
    await waitForProcessed('fleet.cost.posted', fill1.id);
    const fuelEntry = await entryLines('fleet_fuel_log', fill1.id);
    expect(fuelEntry).toEqual([
      expect.objectContaining({ code: '5296', debit_amount: '60000', credit_amount: '0', cost_center_id: vehicle.costCenterId }),
      expect.objectContaining({ debit_amount: '0', credit_amount: '60000', cost_center_id: null }),
    ]);
    // The odometer joined the log; the next fill-up is measured from it.
    const fill2 = (
      await request(server)
        .post('/vehicle-fuel-logs')
        .set(...auth)
        .send({ vehicleId: vehicle.id, fuelDate: today, liters: 30, amountMinorUnits: '45000', odometer: 20700, treasuryId: custody })
        .expect(status(201))
    ).body;
    expect(fill2).toMatchObject({ distanceKm: 300, kmPerLiter: 10 });
    const odometer = (await request(server).get(`/vehicles/${vehicle.id}`).set(...auth).expect(200)).body.odometer;
    expect(odometer).toBe(20700);

    // Void: the cash comes back, the mirror keeps the cost centre, the reading goes. (Its posting first: a void
    // processed before its posting is retried by the outbox, which takes longer than the test should.)
    await waitForProcessed('fleet.cost.posted', fill2.id);
    await request(server).post(`/vehicle-fuel-logs/${fill2.id}/void`).set(...auth).send({ reason: 'تسجيل مكرر' }).expect(status(201));
    expect(await balance(custody)).toBe(-60000);
    await waitForProcessed('fleet.cost.voided', fill2.id);
    const fuelMirror = await entryLines('fleet_fuel_log:void', fill2.id);
    expect(fuelMirror).toEqual([
      expect.objectContaining({ debit_amount: '45000', cost_center_id: null }),
      expect.objectContaining({ code: '5296', credit_amount: '45000', cost_center_id: vehicle.costCenterId }),
    ]);
    expect((await request(server).get(`/vehicles/${vehicle.id}`).set(...auth).expect(200)).body.odometer).toBe(20400);

    // ── the station card: fill-ups on account post nothing; the bill posts them on the station's account ──
    const station = (await request(server).post('/suppliers').set(...auth).send({ name: `محطة ${s}`, defaultCurrency: 'EGP' }).expect(status(201))).body.id as string;
    const onAccount = async (liters: number, amount: string, km: number) =>
      (
        await request(server)
          .post('/vehicle-fuel-logs')
          .set(...auth)
          .send({ vehicleId: vehicle.id, fuelDate: today, liters, amountMinorUnits: amount, odometer: km, paymentMethod: 'account', supplierId: station })
          .expect(status(201))
      ).body as { id: string };
    const a = await onAccount(35, '52500', 20800);
    const b = await onAccount(25, '37500', 21100);
    expect(await entryLines('fleet_fuel_log', a.id)).toEqual([]);
    expect(await supplierBalance(station)).toBe('0');
    const unbilled = (await request(server).get(`/vehicle-fuel-logs?supplierId=${station}&unbilled=true`).set(...auth).expect(200)).body as { id: string }[];
    expect(unbilled.map((f) => f.id).sort()).toEqual([a.id, b.id].sort());
    // The cost report counts their litres and says how much is still waiting for the station's bill (gap #117).
    const costRow = async () =>
      ((await request(server).get(`/fleet-cost-report?from=${today}&to=${today}`).set(...auth).expect(200)).body.rows as { vehicleId: string; unbilledFuelMinorUnits: string }[]).find(
        (r) => r.vehicleId === vehicle.id,
      );
    expect((await costRow())?.unbilledFuelMinorUnits).toBe('90000');

    // The station's printed total must match the selected fill-ups.
    const mismatch = await request(server)
      .post('/fleet-station-bills')
      .set(...auth)
      .send({ supplierId: station, billDate: today, periodFrom: today, periodTo: today, fuelLogIds: [a.id, b.id], stationTotalMinorUnits: '91000' })
      .expect(422);
    expect(mismatch.body.code).toBe('FLEET.BILL_TOTAL_MISMATCH');
    const bill = (
      await request(server)
        .post('/fleet-station-bills')
        .set(...auth)
        .send({ supplierId: station, billDate: today, periodFrom: today, periodTo: today, supplierInvoiceNumber: `INV-${s}`, fuelLogIds: [a.id, b.id], stationTotalMinorUnits: '90000' })
        .expect(status(201))
    ).body;
    expect(bill).toMatchObject({ fillUpCount: 2, total: { amountMinorUnits: '90000' }, supplierInvoiceNumber: `INV-${s}` });
    expect(bill.fillUps).toHaveLength(2);
    expect((await costRow())?.unbilledFuelMinorUnits).toBe('0');
    // A billed fill-up can't be voided on its own.
    const billedVoid = await request(server).post(`/vehicle-fuel-logs/${a.id}/void`).set(...auth).send({ reason: 'x' }).expect(422);
    expect(billedVoid.body.code).toBe('FLEET.FUEL_BILLED');
    await waitForProcessed('fleet.cost.posted', bill.id);
    const billEntry = await entryLines('fleet_station_bill', bill.id);
    expect(billEntry).toEqual([
      expect.objectContaining({ code: '5296', debit_amount: '90000', cost_center_id: vehicle.costCenterId, supplier_id: null }),
      expect.objectContaining({ credit_amount: '90000', supplier_id: station }),
    ]);
    expect(await supplierBalance(station)).toBe('90000');

    // Void the bill: the station is owed nothing again and the fill-ups are free for a corrected bill.
    await request(server).post(`/fleet-station-bills/${bill.id}/void`).set(...auth).send({ reason: 'فاتورة غلط' }).expect(status(201));
    await waitForProcessed('fleet.cost.voided', bill.id);
    expect(await entryLines('fleet_station_bill:void', bill.id)).toEqual([
      expect.objectContaining({ debit_amount: '90000', supplier_id: station }),
      expect.objectContaining({ code: '5296', credit_amount: '90000', cost_center_id: vehicle.costCenterId }),
    ]);
    expect(await supplierBalance(station)).toBe('0');
    const voidedBill = (await request(server).get(`/fleet-station-bills/${bill.id}`).set(...auth).expect(200)).body;
    expect(voidedBill).toMatchObject({ status: 'voided', fillUpCount: 2 });
    const free = (await request(server).get(`/vehicle-fuel-logs?supplierId=${station}&unbilled=true`).set(...auth).expect(200)).body as unknown[];
    expect(free).toHaveLength(2);

    // ── maintenance paid on the workshop's account, a renewal paid from a cash box ──
    const workshop = (await request(server).post('/suppliers').set(...auth).send({ name: `ورشة ${s}`, defaultCurrency: 'EGP' }).expect(status(201))).body.id as string;
    const service = (
      await request(server)
        .post('/vehicle-services')
        .set(...auth)
        .send({ vehicleId: vehicle.id, serviceDate: today, supplierId: workshop, paymentMethod: 'supplier', items: [{ description: 'تغيير زيت', amountMinorUnits: '80000' }] })
        .expect(status(201))
    ).body;
    expect(service.paymentMethod).toBe('supplier');
    await waitForProcessed('fleet.cost.posted', service.id);
    expect(await entryLines('fleet_service', service.id)).toEqual([
      expect.objectContaining({ code: '5297', debit_amount: '80000', cost_center_id: vehicle.costCenterId }),
      expect.objectContaining({ credit_amount: '80000', supplier_id: workshop }),
    ]);
    expect(await supplierBalance(workshop)).toBe('80000');
    await request(server).post(`/vehicle-services/${service.id}/void`).set(...auth).send({ reason: 'غلط' }).expect(status(201));
    await waitForProcessed('fleet.cost.voided', service.id);
    expect(await supplierBalance(workshop)).toBe('0');

    const box = (await request(server).post('/treasuries').set(...auth).send({ code: `FB-${s}`, name: `خزنة أسطول ${s}`, kind: 'cash', currency: 'EGP', branchId: hq }).expect(status(201))).body.id as string;
    // A cash box can't pay out more than it holds.
    const broke = await request(server)
      .post('/vehicle-documents')
      .set(...auth)
      .send({ vehicleId: vehicle.id, kind: 'traffic_licence', documentNumber: `L-${s}`, expiryDate: '2030-01-01', costMinorUnits: '150000', paymentMethod: 'treasury', treasuryId: box })
      .expect(422);
    expect(broke.body.code).toBe('TREASURY.INSUFFICIENT_BALANCE');
    await db.updateTable('treasuries').set({ opening_balance_amount: '200000' }).where('id', '=', box).execute();
    const licence = (
      await request(server)
        .post('/vehicle-documents')
        .set(...auth)
        .send({ vehicleId: vehicle.id, kind: 'traffic_licence', documentNumber: `L-${s}`, startDate: today, expiryDate: '2030-01-01', costMinorUnits: '150000', paymentMethod: 'treasury', treasuryId: box })
        .expect(status(201))
    ).body;
    expect(licence).toMatchObject({ paymentMethod: 'treasury', cost: { amountMinorUnits: '150000' }, paidDate: today });
    expect(await balance(box)).toBe(50000);
    await waitForProcessed('fleet.cost.posted', licence.id);
    expect(await entryLines('fleet_document', licence.id)).toEqual([
      expect.objectContaining({ code: '5298', debit_amount: '150000', cost_center_id: vehicle.costCenterId }),
      expect.objectContaining({ credit_amount: '150000' }),
    ]);
    // A paid renewal isn't deleted: its payment is voided first.
    const del = await request(server).delete(`/vehicle-documents/${licence.id}`).set(...auth).expect(422);
    expect(del.body.code).toBe('FLEET.DOCUMENT_PAID');
    await request(server).post(`/vehicle-documents/${licence.id}/void-payment`).set(...auth).send({ reason: 'دفع غلط' }).expect(status(201));
    expect(await balance(box)).toBe(200000);
    await waitForProcessed('fleet.cost.voided', licence.id);
    expect(await entryLines('fleet_document:void', licence.id)).toHaveLength(2);
    await request(server).delete(`/vehicle-documents/${licence.id}`).set(...auth).expect(204);

    // The consumption summary: 300 km on the measured fill-up b (on account), from a's reading.
    const summary = (await request(server).get(`/vehicle-fuel-logs/summary?vehicleId=${vehicle.id}`).set(...auth).expect(200)).body;
    expect(summary).toEqual([expect.objectContaining({ vehicleId: vehicle.id, fillUps: 3, liters: 100 })]);
   }, 120_000);

  it('refuses a fill-up on a station’s account without Accounting', async () => {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const s = Date.now().toString().slice(-6);
    const branches = (await request(server).get('/branches').set(...auth).expect(200)).body as { id: string; isMain: boolean }[];
    const vehicle = (await request(server).post('/vehicles').set(...auth).send({ plateNumber: `ف م ${s}`, branchId: branches.find((b) => b.isMain)!.id }).expect(status(201))).body;
    const station = (await request(server).post('/suppliers').set(...auth).send({ name: `محطة بدون حسابات ${s}`, defaultCurrency: 'EGP' }).expect(status(201))).body.id;
    await setToggle('accounting', false);
    try {
      const res = await request(server)
        .post('/vehicle-fuel-logs')
        .set(...auth)
        .send({ vehicleId: vehicle.id, fuelDate: localIsoDate(), liters: 10, amountMinorUnits: '15000', paymentMethod: 'account', supplierId: station })
        .expect(422);
      expect(res.body.code).toBe('FLEET.ON_ACCOUNT_NEEDS_ACCOUNTING');
    } finally {
      await setToggle('accounting', true);
    }
  });
});
