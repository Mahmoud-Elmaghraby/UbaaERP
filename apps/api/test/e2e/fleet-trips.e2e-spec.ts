import { randomUUID } from 'node:crypto';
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

const egp = (minor: string) => ({ amountMinorUnits: minor, currency: 'EGP' });

/**
 * Light fleet, part 3b (migration 0163): a trip is planned with confirmed delivery notes only (one live trip per
 * note), goes out with its odometer joining the vehicle's log, each note is marked delivered / returned, and it comes
 * back only once every note has a result; a returned note can go out again. A driver holding only fleet.trips.drive
 * sees and drives only his own trips. The manifest prints.
 */
describe('Fleet: trips with delivery notes (e2e)', () => {
  let app: INestApplication;
  let owner: LoggedInSession;
  let db: Kysely<TenantDatabase>;
  const schema = () => process.env.TEST_E2E_TENANT_SCHEMA as string;
  const toggleKeys = ['fleet', 'sales.sales_orders', 'sales.deliveries', 'purchases.purchase_orders', 'purchases.goods_receipts'];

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

  beforeEach(async () => {
    await setToggle('fleet', true);
    await setToggle('sales.sales_orders', true);
    await setToggle('sales.deliveries', true);
    await setToggle('purchases.purchase_orders', false);
    await setToggle('purchases.goods_receipts', false);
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

  it('loads confirmed notes, goes out, marks them, comes back, and lets a returned note go out again', async () => {
    const server = app.getHttpServer();
    const auth = authHeader(owner);
    const s = Date.now().toString().slice(-6);
    const branches = (await request(server).get('/branches').set(...auth).expect(200)).body as { id: string; isMain: boolean }[];
    const hq = branches.find((b) => b.isMain)!.id;

    // Stock in a new warehouse of the main branch, through a direct purchase invoice.
    const supplier = (await request(server).post('/suppliers').set(...auth).send({ name: `مورد رحلات ${s}`, defaultCurrency: 'EGP' }).expect(status(201))).body.id as string;
    const product = (await request(server).post('/products').set(...auth).send({ code: `TR-${s}`, name: `بسكويت ${s}` }).expect(status(201))).body;
    const variantId = product.variants[0].id as string;
    const warehouseId = (await request(server).post('/warehouses').set(...auth).send({ code: `TW-${s}`, name: `مخزن رحلات ${s}`, branchId: hq }).expect(status(201))).body.id as string;
    const invoice = (
      await request(server)
        .post('/purchase-invoices')
        .set(...auth)
        .send({ supplierId: supplier, warehouseId, invoiceDate: localIsoDate(), directLines: [{ productVariantId: variantId, quantityInvoiced: 20, unitPrice: egp('1000'), taxRuleIds: [] }] })
        .expect(status(201))
    ).body.id as string;
    await request(server).post(`/purchase-invoices/${invoice}/post`).set(...auth).expect(status(201));
    const receipt = await db.selectFrom('goods_receipts').select('id').where('source_purchase_invoice_id', '=', invoice).executeTakeFirstOrThrow();
    await waitForProcessed('purchases.goods_receipt.confirmed', receipt.id);

    // An order delivered in three notes: two confirmed, one left as a draft.
    const customer = (await request(server).post('/customers').set(...auth).send({ name: `عميل رحلات ${s}`, defaultCurrency: 'EGP', phone: '01000000000' }).expect(status(201))).body.id as string;
    const order = (
      await request(server).post('/sales-orders').set(...auth).send({ customerId: customer, lines: [{ productVariantId: variantId, quantity: 6, unitPrice: egp('2000') }] }).expect(status(201))
    ).body;
    await request(server).post(`/sales-orders/${order.id}/confirm`).set(...auth).expect(status(201));
    const note = async (confirm: boolean) => {
      const d = (
        await request(server)
          .post('/deliveries')
          .set(...auth)
          .send({ salesOrderId: order.id, warehouseId, lines: [{ salesOrderLineId: order.lines[0].id, quantityDelivered: 2 }] })
          .expect(status(201))
      ).body.id as string;
      if (confirm) await request(server).post(`/deliveries/${d}/confirm`).set(...auth).expect(status(201));
      return d;
    };
    const d1 = await note(true);
    const d2 = await note(true);
    const draft = await note(false);

    // The driver: an employee with a login that holds only fleet.trips.drive.
    const role = (await request(server).post('/roles').set(...auth).send({ name: `driver ${s}`, permissionKeys: ['fleet.trips.drive'] }).expect(status(201))).body.id as string;
    const email = `fleet-driver-${s}@e2e.test`;
    const user = (await request(server).post('/users').set(...auth).send({ email, password: 'Password12345', fullName: `سواق ${s}`, roleId: role }).expect(status(201))).body.id as string;
    const employeeId = randomUUID();
    await db.insertInto('employees').values({
      id: employeeId, code: `DRV-${s}`, full_name: `سواق ${s}`, national_id: null, national_id_expiry: null, gender: null, birth_date: null, phone: null,
      email: null, address: null, emergency_contact_name: null, emergency_contact_phone: null, branch_id: hq, department_id: null, job_title_id: null,
      manager_id: null, user_id: user, hire_date: '2026-01-01', termination_date: null, termination_reason: null, bank_name: null, bank_account: null, notes: null,
    }).execute();
    const driver = await loginAs(app, schema(), email, 'Password12345');

    const vehicle = (await request(server).post('/vehicles').set(...auth).send({ plateNumber: `ر ح ${s}`, vehicleType: 'van', branchId: hq, odometer: 1000 }).expect(status(201))).body.id as string;

    // Only confirmed notes load.
    const refused = await request(server)
      .post('/vehicle-trips')
      .set(...auth)
      .send({ vehicleId: vehicle, tripDate: localIsoDate(), driverEmployeeId: employeeId, deliveryIds: [d1, draft] })
      .expect(status(422));
    expect(refused.body.code).toBe('FLEET.TRIP_DELIVERY_NOT_CONFIRMED');

    const trip = (
      await request(server)
        .post('/vehicle-trips')
        .set(...auth)
        .send({ vehicleId: vehicle, tripDate: localIsoDate(), driverEmployeeId: employeeId, helperName: `مساعد ${s}`, route: 'مدينة نصر', deliveryIds: [d1, d2] })
        .expect(status(201))
    ).body as { id: string; number: string; status: string; driverName: string; deliveries: { deliveryId: string; sequence: number }[] };
    expect(trip).toMatchObject({ status: 'planned', driverName: `سواق ${s}` });
    expect(trip.deliveries.map((d) => [d.deliveryId, d.sequence])).toEqual([[d1, 1], [d2, 2]]);

    // A note sits on one live trip only.
    const other = (await request(server).post('/vehicle-trips').set(...auth).send({ vehicleId: vehicle, tripDate: localIsoDate(), driverName: 'حد تاني' }).expect(status(201))).body as { id: string };
    const twice = await request(server).post(`/vehicle-trips/${other.id}/deliveries`).set(...auth).send({ deliveryIds: [d2] }).expect(status(422));
    expect(twice.body.code).toBe('FLEET.TRIP_DELIVERY_ON_TRIP');
    const candidates = (await request(server).get('/vehicle-trips/delivery-candidates').query({ vehicleId: vehicle }).set(...auth).expect(status(200))).body as { id: string }[];
    expect(candidates.map((c) => c.id)).not.toContain(d1);
    expect(candidates.map((c) => c.id)).not.toContain(draft);

    // The driver sees only his trip and can't plan one.
    const mine = (await request(server).get('/vehicle-trips').set(...authHeader(driver)).expect(status(200))).body as { id: string }[];
    expect(mine.map((t) => t.id)).toEqual([trip.id]);
    await request(server).post('/vehicle-trips').set(...authHeader(driver)).send({ vehicleId: vehicle, tripDate: localIsoDate(), driverName: 'x' }).expect(status(403));
    const notHis = await request(server).post(`/vehicle-trips/${other.id}/out`).set(...authHeader(driver)).send({}).expect(status(422));
    expect(notHis.body.code).toBe('FLEET.TRIP_NOT_YOUR_TRIP');

    // Out: the odometer joins the vehicle's log; a second trip of the same vehicle can't go out meanwhile.
    const out = (await request(server).post(`/vehicle-trips/${trip.id}/out`).set(...authHeader(driver)).send({ odometerOut: 1010 }).expect(status(201))).body;
    expect(out).toMatchObject({ status: 'out', odometerOut: 1010 });
    const busy = await request(server).post(`/vehicle-trips/${other.id}/out`).set(...auth).send({}).expect(status(422));
    expect(busy.body.code).toBe('FLEET.TRIP_VEHICLE_OUT');
    const locked = await request(server).delete(`/vehicle-trips/${trip.id}/deliveries/${d2}`).set(...auth).expect(status(422));
    expect(locked.body.code).toBe('FLEET.TRIP_DELIVERIES_LOCKED');

    // Back only once every note has a result.
    await request(server).post(`/vehicle-trips/${trip.id}/deliveries/${d1}/mark`).set(...authHeader(driver)).send({ result: 'delivered' }).expect(status(201));
    const early = await request(server).post(`/vehicle-trips/${trip.id}/return`).set(...authHeader(driver)).send({ odometerIn: 1060 }).expect(status(422));
    expect(early.body.code).toBe('FLEET.TRIP_DELIVERIES_PENDING');
    const below = await request(server)
      .post(`/vehicle-trips/${trip.id}/return`)
      .set(...authHeader(driver))
      .send({ odometerIn: 1005, results: [{ deliveryId: d2, result: 'returned', note: 'المحل مقفول' }] })
      .expect(status(422));
    expect(below.body.code).toBe('FLEET.TRIP_ODOMETER_IN_BELOW_OUT');
    const back = (
      await request(server)
        .post(`/vehicle-trips/${trip.id}/return`)
        .set(...authHeader(driver))
        .send({ odometerIn: 1062.5, results: [{ deliveryId: d2, result: 'returned', note: 'المحل مقفول' }] })
        .expect(status(201))
    ).body;
    expect(back).toMatchObject({ status: 'returned', odometerIn: 1062.5, distanceKm: 52.5, deliveredCount: 1, returnedCount: 1 });
    const readings = await db.selectFrom('vehicle_odometer_readings').select(['reading', 'source']).where('source_id', '=', trip.id).orderBy('reading').execute();
    expect(readings.map((r) => [Number(r.reading), r.source])).toEqual([[1010, 'trip'], [1062.5, 'trip']]);
    const vehicleRow = await db.selectFrom('vehicles').select('odometer').where('id', '=', vehicle).executeTakeFirstOrThrow();
    expect(Number(vehicleRow.odometer)).toBe(1062.5);

    // The returned note can go out again; the delivered one can't.
    const again = (await request(server).post(`/vehicle-trips/${other.id}/deliveries`).set(...auth).send({ deliveryIds: [d2] }).expect(status(201))).body;
    expect(again.deliveries.map((d: { deliveryId: string }) => d.deliveryId)).toEqual([d2]);
    const delivered = await request(server).post(`/vehicle-trips/${other.id}/deliveries`).set(...auth).send({ deliveryIds: [d1] }).expect(status(422));
    expect(delivered.body.code).toBe('FLEET.TRIP_DELIVERY_ON_TRIP');

    // Cancelling the planned trip frees its note; a returned trip can't be cancelled.
    await request(server).post(`/vehicle-trips/${other.id}/cancel`).set(...auth).send({ reason: 'اتأجلت' }).expect(status(201));
    const cancelBack = await request(server).post(`/vehicle-trips/${trip.id}/cancel`).set(...auth).send({ reason: 'x' }).expect(status(422));
    expect(cancelBack.body.code).toBe('FLEET.TRIP_STATUS');

    // The manifest prints the notes in loading order.
    const printed = (await request(server).get(`/print/vehicle_trip/${trip.id}`).set(...auth).expect(status(200))).body as { document: { number: string; lines: { sku: string }[] } };
    expect(printed.document.number).toBe(trip.number);
    expect(printed.document.lines.map((l) => l.sku)).toHaveLength(2);

    // Deliveries off: notes can't be loaded (the trip itself still works).
    await setToggle('sales.deliveries', false);
    owner = await loginAs(app, schema(), E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD);
    const off = await request(server)
      .post('/vehicle-trips')
      .set(...authHeader(owner))
      .send({ vehicleId: vehicle, tripDate: localIsoDate(), driverName: 'حد', deliveryIds: [d2] })
      .expect(status(422));
    expect(off.body.code).toBe('FLEET.TRIP_DELIVERIES_OFF');
  });
});
