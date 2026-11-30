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
 * Light fleet, part 1 (migration 0160): the vehicle file with its own cost centre, the van-warehouse link, drivers,
 * the odometer log (never backwards), renewals with alerts, and maintenance plans counted from the maintenance log.
 */
describe('Fleet: the vehicle file, renewals and maintenance (e2e)', () => {
  let app: INestApplication;
  let owner: LoggedInSession;
  let db: Kysely<TenantDatabase>;
  const schema = () => process.env.TEST_E2E_TENANT_SCHEMA as string;
  const toggleKeys = ['fleet'];

  beforeAll(async () => {
    app = await createE2eApp();
    db = createTenantKyselyClient(mustGetTestDatabaseUrl(), schema());
  });

  afterAll(async () => {
    await db.destroy();
    await app.close();
  });

  serializeModuleToggles(() => db, toggleKeys);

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

  function addDays(days: number): string {
    const d = new Date();
    d.setDate(d.getDate() + days);
    return localIsoDate(d);
  }

  it('refuses writes while the fleet switch is off (history stays readable)', async () => {
    await setToggle('fleet', false);
    owner = await loginAs(app, schema(), E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD);
    const branches = (await request(app.getHttpServer()).get('/branches').set(...authHeader(owner)).expect(200)).body as { id: string; isMain: boolean }[];
    await request(app.getHttpServer())
      .post('/vehicles')
      .set(...authHeader(owner))
      .send({ plateNumber: `off ${Date.now()}`, branchId: branches.find((b) => b.isMain)!.id })
      .expect(403);
    await request(app.getHttpServer()).get('/vehicles').set(...authHeader(owner)).expect(200);
  });

  it('keeps the vehicle file, drivers, odometer, renewals and maintenance plans', async () => {
    await setToggle('fleet', true);
    owner = await loginAs(app, schema(), E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD);
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const s = Date.now().toString().slice(-6);
    const today = localIsoDate();

    const branches = (await request(server).get('/branches').set(...auth).expect(200)).body as { id: string; isMain: boolean }[];
    const hq = branches.find((b) => b.isMain)!.id;

    // ── the file: its own cost centre, the first odometer reading and driver ──
    const vehicle = await request(server)
      .post('/vehicles')
      .set(...auth)
      .send({ plateNumber: `ق ر ${s}`, vehicleType: 'van', make: 'Suzuki', branchId: hq, odometer: 10000, driverName: `سواق ${s}` })
      .expect(status(201));
    expect(vehicle.body).toMatchObject({ plateNumber: `ق ر ${s}`, odometer: 10000, status: 'active', ownership: 'owned', driver: { name: `سواق ${s}` } });
    expect(vehicle.body.code).toMatch(/^VH-/);
    const cc = await db.selectFrom('cost_centers').select(['code', 'name']).where('id', '=', vehicle.body.costCenterId).executeTakeFirstOrThrow();
    expect(cc).toEqual({ code: vehicle.body.costCenterCode, name: `عربية ق ر ${s}` });
    const id = vehicle.body.id as string;

    const dup = await request(server).post('/vehicles').set(...auth).send({ plateNumber: `ق ر ${s}`, branchId: hq }).expect(409);
    expect(dup.body.code).toBe('VEHICLE.DUPLICATE_PLATE_NUMBER');

    // ── the rep's van warehouse: at most one vehicle each ──
    const van = await request(server).post('/warehouses').set(...auth).send({ code: `FV-${s}`, name: `عربية مخزن ${s}`, kind: 'van' }).expect(status(201));
    const plain = await request(server).post('/warehouses').set(...auth).send({ code: `FW-${s}`, name: `مخزن ${s}` }).expect(status(201));
    const notVan = await request(server).patch(`/vehicles/${id}`).set(...auth).send({ warehouseId: plain.body.id }).expect(422);
    expect(notVan.body.code).toBe('FLEET.WAREHOUSE_NOT_VAN');
    await request(server).patch(`/vehicles/${id}`).set(...auth).send({ warehouseId: van.body.id }).expect(status(200));
    const other = await request(server).post('/vehicles').set(...auth).send({ plateNumber: `ب ب ${s}`, branchId: hq }).expect(status(201));
    const taken = await request(server).patch(`/vehicles/${other.body.id}`).set(...auth).send({ warehouseId: van.body.id }).expect(422);
    expect(taken.body.code).toBe('FLEET.WAREHOUSE_TAKEN');

    // ── drivers: a new driver closes the current assignment ──
    const drivers = await request(server).post(`/vehicles/${id}/drivers`).set(...auth).send({ driverName: `سواق تاني ${s}`, fromDate: addDays(1) }).expect(status(201));
    expect(drivers.body).toHaveLength(2);
    expect(drivers.body[0]).toMatchObject({ driverName: `سواق تاني ${s}`, fromDate: addDays(1), toDate: null });
    expect(drivers.body[1]).toMatchObject({ driverName: `سواق ${s}`, toDate: today });
    const early = await request(server).post(`/vehicles/${id}/drivers`).set(...auth).send({ driverName: 'x', fromDate: addDays(-30) }).expect(422);
    expect(early.body.code).toBe('FLEET.DRIVER_BEFORE_CURRENT');

    // ── odometer: never backwards ──
    await request(server).post(`/vehicles/${id}/odometer`).set(...auth).send({ readingDate: today, reading: 12000 }).expect(status(201));
    const back = await request(server).post(`/vehicles/${id}/odometer`).set(...auth).send({ readingDate: today, reading: 11000 }).expect(422);
    expect(back.body.code).toBe('FLEET.ODOMETER_BACKWARDS');
    expect((await request(server).get(`/vehicles/${id}`).set(...auth).expect(200)).body.odometer).toBe(12000);

    // ── renewals: due soon → alert; renewing clears it and keeps the history ──
    const licence = await request(server)
      .post('/vehicle-documents')
      .set(...auth)
      .send({ vehicleId: id, kind: 'traffic_licence', documentNumber: `L-${s}`, expiryDate: addDays(10), remindDays: 30 })
      .expect(status(201));
    expect(licence.body).toMatchObject({ status: 'due_soon', daysLeft: 10, vehiclePlate: `ق ر ${s}` });
    let alerts = (await request(server).get(`/vehicles/${id}/alerts`).set(...auth).expect(200)).body as { kind: string; refId: string }[];
    expect(alerts).toEqual([expect.objectContaining({ kind: 'document_due', refId: licence.body.id })]);
    expect((await request(server).get(`/vehicles/${id}`).set(...auth).expect(200)).body.alertCount).toBe(1);

    const renewed = await request(server)
      .post(`/vehicle-documents/${licence.body.id}/renew`)
      .set(...auth)
      .send({ documentNumber: `L2-${s}`, startDate: addDays(10), expiryDate: addDays(375) })
      .expect(status(201));
    expect(renewed.body).toMatchObject({ status: 'valid', kind: 'traffic_licence', vehicleId: id });
    const history = (await request(server).get('/vehicle-documents').query({ vehicleId: id, includeRenewed: true }).set(...auth).expect(200)).body as { id: string; status: string }[];
    expect(history.find((d) => d.id === licence.body.id)?.status).toBe('renewed');
    const editOld = await request(server).patch(`/vehicle-documents/${licence.body.id}`).set(...auth).send({ notes: 'x' }).expect(422);
    expect(editOld.body.code).toBe('FLEET.DOCUMENT_RENEWED');
    alerts = (await request(server).get(`/vehicles/${id}/alerts`).set(...auth).expect(200)).body;
    expect(alerts).toEqual([]);

    // ── maintenance: plan every 5000 km from a baseline at 10000 ──
    const typeName = `زيت ${s}`;
    const type = await request(server).post('/vehicle-service-types').set(...auth).send({ name: typeName, intervalKm: 5000, intervalMonths: 6 }).expect(status(201));
    const plan = await request(server)
      .post(`/vehicles/${id}/plans`)
      .set(...auth)
      .send({ serviceTypeId: type.body.id, baselineDate: today, baselineOdometer: 10000 })
      .expect(status(201));
    expect(plan.body).toMatchObject({ intervalKm: 5000, intervalMonths: 6, nextDueOdometer: 15000, kmLeft: 3000, dueStatus: 'ok' });

    await request(server).post(`/vehicles/${id}/odometer`).set(...auth).send({ readingDate: today, reading: 14700 }).expect(status(201));
    let plans = (await request(server).get(`/vehicles/${id}/plans`).set(...auth).expect(200)).body as { dueStatus: string; lastServiceNumber: string | null }[];
    expect(plans[0]!.dueStatus).toBe('due_soon');
    alerts = (await request(server).get(`/vehicles/${id}/alerts`).set(...auth).expect(200)).body;
    expect(alerts).toEqual([expect.objectContaining({ kind: 'service_due', refId: plan.body.id })]);

    // A maintenance record with that type resets the plan; its odometer joins the log.
    const record = await request(server)
      .post('/vehicle-services')
      .set(...auth)
      .send({ vehicleId: id, serviceDate: today, odometer: 14800, vendorName: `ورشة ${s}`, items: [{ serviceTypeId: type.body.id, amountMinorUnits: '45000' }, { description: 'غسيل', amountMinorUnits: '5000' }] })
      .expect(status(201));
    expect(record.body).toMatchObject({ number: expect.stringMatching(/^MS-/), total: { amountMinorUnits: '50000' }, status: 'done' });
    expect(record.body.items).toHaveLength(2);
    plans = (await request(server).get(`/vehicles/${id}/plans`).set(...auth).expect(200)).body;
    expect(plans[0]).toMatchObject({ dueStatus: 'ok', lastServiceNumber: record.body.number, lastOdometer: 14800, nextDueOdometer: 19800 });
    expect((await request(server).get(`/vehicles/${id}`).set(...auth).expect(200)).body.odometer).toBe(14800);

    // The record's reading can't be deleted by hand; voiding the record takes it away and the plan is due again.
    const log = (await request(server).get(`/vehicles/${id}/odometer`).set(...auth).expect(200)).body as { id: string; source: string }[];
    const fromRecord = log.find((r) => r.source === 'service')!;
    const locked = await request(server).delete(`/vehicles/${id}/odometer/${fromRecord.id}`).set(...auth).expect(422);
    expect(locked.body.code).toBe('FLEET.ODOMETER_FROM_DOCUMENT');
    await request(server).post(`/vehicle-services/${record.body.id}/void`).set(...auth).send({ reason: 'غلط' }).expect(status(201));
    expect((await request(server).get(`/vehicles/${id}`).set(...auth).expect(200)).body.odometer).toBe(14700);
    plans = (await request(server).get(`/vehicles/${id}/plans`).set(...auth).expect(200)).body;
    expect(plans[0]!.dueStatus).toBe('due_soon');

    // A type in use can't be deleted.
    const inUse = await request(server).delete(`/vehicle-service-types/${type.body.id}`).set(...auth).expect(422);
    expect(inUse.body.code).toBe('FLEET.SERVICE_TYPE_IN_USE');
  });

  it('a viewer reads the fleet but cannot change it', async () => {
    await setToggle('fleet', true);
    owner = await loginAs(app, schema(), E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD);
    const server = app.getHttpServer();
    const s = Date.now().toString().slice(-6);
    const role = await request(server).post('/roles').set(...authHeader(owner)).send({ name: `fleet viewer ${s}`, permissionKeys: ['fleet.view'] }).expect(201);
    const email = `fleet-viewer-${s}@e2e.test`;
    await request(server)
      .post('/users')
      .set(...authHeader(owner))
      .send({ email, password: 'Password12345', fullName: `viewer ${s}`, roleId: role.body.id })
      .expect(201);
    const viewer = await loginAs(app, schema(), email, 'Password12345');
    await request(server).get('/vehicles').set(...authHeader(viewer)).expect(200);
    await request(server).get('/vehicles/alerts').set(...authHeader(viewer)).expect(200);
    await request(server).post('/vehicles').set(...authHeader(viewer)).send({ plateNumber: `x ${s}`, branchId: '00000000-0000-0000-0000-000000000000' }).expect(403);
    await request(server).post('/vehicle-services').set(...authHeader(viewer)).send({}).expect(403);
  });
});
