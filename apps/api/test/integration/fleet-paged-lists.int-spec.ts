import { randomUUID } from 'node:crypto';
import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../src/database/tenant/kysely-client';
import { StationBillsService } from '../../src/modules/fleet/application/station-bills.service';
import { VehicleDocumentsService } from '../../src/modules/fleet/application/vehicle-documents.service';
import { VehicleMaintenanceService } from '../../src/modules/fleet/application/vehicle-maintenance.service';
import { VehicleRentService } from '../../src/modules/fleet/application/vehicle-rent.service';
import { VehiclesService } from '../../src/modules/fleet/application/vehicles.service';
import { daysBetween } from '../../src/modules/fleet/domain/fleet-due';
import type { ListScope } from '../../src/shared/list-scope/list-scope';
import { localIsoDate } from '../../src/shared/time/local-date';
import { mainBranchId, openIntegrationDb, uniqueSuffix } from './tenant-db';

/**
 * Gap #59 wave 2, the fleet: stations' bills, renewals, the maintenance log, rent contracts and months, and a
 * vehicle's odometer log page in SQL. The maintenance log and rent months used to stop silently at 1,000 rows and the
 * odometer log at 500; a branch user must see only his branch's rows, in SQL. Every query is narrowed to this test's
 * rows (their numbers / plates carry the suffix) — the shared schema holds other suites' rows.
 */
describe('Fleet server-paged lists (integration, real Postgres)', () => {
  let db: Kysely<TenantDatabase>;
  let main: string;
  let otherBranch: string;
  let s: string;
  const all: ListScope = { branchIds: null, mainBranchId: null };
  let otherOnly: ListScope;
  // Only the list / page methods are exercised: they use none of the services' collaborators.
  const bills = new StationBillsService(null as never, null as never, null as never);
  const documents = new VehicleDocumentsService(null as never);
  const maintenance = new VehicleMaintenanceService(null as never, null as never, null as never, null as never);
  const rent = new VehicleRentService(null as never, null as never);
  const vehicles = new VehiclesService(null as never, null as never);

  let station: string;
  let lessor: string;
  let vanA: string;
  let vanB: string;

  const SERVICES = 1_050;
  const CHARGES = 1_005;
  const READINGS = 520;
  const today = localIsoDate();
  const dayOffset = (days: number) => {
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  };
  const chargeStatus = (i: number) => (i % 10 === 0 ? 'voided' : i % 7 === 0 ? 'skipped' : i % 3 === 0 ? 'draft' : 'posted');

  beforeAll(async () => {
    db = openIntegrationDb();
    s = uniqueSuffix();
    main = await mainBranchId(db);
    otherBranch = randomUUID();
    await db.insertInto('branches').values({ id: otherBranch, name: `FB ${s}`, code: `FB-${s}`, address: null, is_active: true, custom_fields: '{}' }).execute();
    otherOnly = { branchIds: [otherBranch], mainBranchId: main };

    const costCenter = randomUUID();
    await db.insertInto('cost_centers').values({ id: costCenter, code: `FCC-${s}`, name: `مركز ${s}`, is_active: true, notes: null, custom_fields: '{}' }).execute();
    const supplier = async (name: string) => {
      const id = randomUUID();
      await db.insertInto('suppliers').values({ id, name: `${name} ${s}`, code: `FS-${uniqueSuffix()}`, default_currency: 'EGP', is_active: true, custom_fields: '{}' }).execute();
      return id;
    };
    station = await supplier('محطة');
    lessor = await supplier('مؤجر');
    const vehicle = async (key: string, branchId: string) => {
      const id = randomUUID();
      await db
        .insertInto('vehicles')
        .values({ id, code: `FV-${key}-${s}`, plate_number: `ف ${key} ${s}`, branch_id: branchId, cost_center_id: costCenter, ownership: 'rented' })
        .execute();
      return id;
    };
    vanA = await vehicle('a', main);
    vanB = await vehicle('b', otherBranch);

    // Maintenance: 1,050 records on van A (every 10th voided, 100.00 each), two on van B in the other branch.
    const services = Array.from({ length: SERVICES }, (_, i) => ({
      id: randomUUID(),
      number: `MS-${s}-${String(i).padStart(4, '0')}`,
      vehicle_id: vanA,
      branch_id: main,
      service_date: dayOffset(-(i % 300)),
      vendor_name: i === 5 ? `ورشة البحث ${s}` : null,
      currency: 'EGP',
      total_minor: '10000',
      status: i % 10 === 0 ? 'voided' : 'done',
    }));
    services.push(
      ...['b1', 'b2'].map((key) => ({
        id: randomUUID(),
        number: `MS-${s}-${key}`,
        vehicle_id: vanB,
        branch_id: otherBranch,
        service_date: today,
        vendor_name: null,
        currency: 'EGP',
        total_minor: '5000',
        status: 'done',
      })),
    );
    for (let i = 0; i < services.length; i += 500) await db.insertInto('vehicle_services').values(services.slice(i, i + 500)).execute();

    // Stations' bills: two on the main branch (one voided), one on the other branch.
    const bill = async (key: string, branchId: string, status: string, total: string, invoice: string | null) => {
      await db
        .insertInto('fleet_station_bills')
        .values({
          id: randomUUID(),
          number: `SB-${s}-${key}`,
          supplier_id: station,
          branch_id: branchId,
          bill_date: '2026-11-30',
          period_from: '2026-11-01',
          period_to: '2026-11-30',
          supplier_invoice_number: invoice,
          currency: 'EGP',
          total_minor: total,
          category_id: null,
          fuel_log_ids: [],
          status,
        })
        .execute();
    };
    await bill('1', main, 'posted', '120000', `INV-${s}`);
    await bill('2', main, 'voided', '50000', null);
    await bill('3', otherBranch, 'posted', '30000', null);

    // Renewals of van A: expired, due soon, valid, and an old one renewed by the valid one; a driver's licence by name.
    const doc = async (kind: string, expiry: number, extra: Partial<{ vehicle_id: string | null; holder_name: string | null; renewed_by_id: string; document_number: string }> = {}) => {
      const id = randomUUID();
      await db
        .insertInto('vehicle_documents')
        .values({ id, vehicle_id: vanA, kind, expiry_date: dayOffset(expiry), remind_days: 30, document_number: `D-${s}-${uniqueSuffix()}`, ...extra })
        .execute();
      return id;
    };
    await doc('traffic_licence', -10);
    await doc('insurance', 5);
    const valid = await doc('inspection', 200);
    await doc('inspection', -400, { renewed_by_id: valid });
    await doc('driver_licence', 60, { vehicle_id: null, holder_name: `سواق ${s}` });

    // Rent: a running contract per van, an ended one on van A; 1,005 months on van A's running contract, one on van B's.
    const contract = async (key: string, vehicleId: string, branchId: string, status: string, start: string) => {
      const id = randomUUID();
      await db
        .insertInto('vehicle_rent_contracts')
        .values({
          id,
          number: `VR-${s}-${key}`,
          vehicle_id: vehicleId,
          supplier_id: lessor,
          branch_id: branchId,
          currency: 'EGP',
          start_date: start,
          monthly_amount_minor: '300000',
          status,
          return_date: status === 'ended' ? '2025-12-31' : null,
          lessor_reference: key === 'a' ? `REF-${s}` : null,
        })
        .execute();
      await db.insertInto('vehicle_rent_contract_events').values({ id: randomUUID(), contract_id: id, kind: 'created', effective_date: start, amount_minor: '300000' }).execute();
      return id;
    };
    const runningA = await contract('a', vanA, main, 'active', '2025-01-01');
    await contract('old', vanA, main, 'ended', '2024-01-01');
    const runningB = await contract('b', vanB, otherBranch, 'paused', '2025-06-01');
    const charges = Array.from({ length: CHARGES }, (_, i) => ({
      id: randomUUID(),
      number: `RT-${s}-${String(i).padStart(4, '0')}`,
      contract_id: runningA,
      vehicle_id: vanA,
      branch_id: main,
      supplier_id: lessor,
      due_date: dayOffset(-i),
      amount_minor: '1000',
      currency: 'EGP',
      status: chargeStatus(i),
    }));
    charges.push({ id: randomUUID(), number: `RT-${s}-b`, contract_id: runningB, vehicle_id: vanB, branch_id: otherBranch, supplier_id: lessor, due_date: today, amount_minor: '7000', currency: 'EGP', status: 'draft' });
    for (let i = 0; i < charges.length; i += 500) await db.insertInto('vehicle_rent_charges').values(charges.slice(i, i + 500)).execute();

    // Odometer: 520 readings on van A, alternately by hand and from fill-ups.
    const readings = Array.from({ length: READINGS }, (_, i) => ({
      id: randomUUID(),
      vehicle_id: vanA,
      reading_date: dayOffset(-(READINGS - i)),
      reading: String(1000 + i * 10),
      source: i % 2 === 0 ? 'manual' : 'fuel',
      notes: i === 11 ? `FL-${s}` : null,
    }));
    await db.insertInto('vehicle_odometer_readings').values(readings).execute();
  });

  afterAll(async () => {
    await db.destroy();
  });

  it('pages the maintenance log past the old 1,000-row cap, with counts, totals, filters and the branch rule', async () => {
    const voided = Math.ceil(SERVICES / 10);
    const page = await maintenance.pageRecords(db, { q: s, vehicleId: vanA }, all, { limit: 100, offset: 1_000 });
    expect(page.total).toBe(SERVICES);
    expect(page.rows).toHaveLength(SERVICES - 1_000);
    expect(page.statusCounts).toMatchObject({ all: SERVICES, voided, done: SERVICES - voided });
    expect(page.totals).toEqual([{ currency: 'EGP', count: SERVICES, totalMinorUnits: String((SERVICES - voided) * 10_000), outstandingMinorUnits: '0' }]);
    expect(await maintenance.listRecords(db, { vehicleId: vanA, includeVoided: true })).toHaveLength(SERVICES);

    const done = await maintenance.pageRecords(db, { q: s, status: 'done', fromDate: today, toDate: today }, all, { limit: 200, offset: 0 });
    // Van A's records dated today are all voided (every 300th is every 10th): only van B's two are done today.
    expect(done.rows.map((r) => r.number).sort()).toEqual([`MS-${s}-b1`, `MS-${s}-b2`]);
    const search = await maintenance.pageRecords(db, { q: `ورشة البحث ${s}` }, all, { limit: 50, offset: 0 });
    expect(search.rows.map((r) => r.number)).toEqual([`MS-${s}-0005`]);

    const other = await maintenance.pageRecords(db, { q: s }, otherOnly, { limit: 50, offset: 0 });
    expect(other.rows.map((r) => r.number).sort()).toEqual([`MS-${s}-b1`, `MS-${s}-b2`]);
    expect(other.totals[0]?.totalMinorUnits).toBe('10000');
  });

  it("pages the stations' bills: tabs, totals of the posted bills, station, search and the branch rule", async () => {
    const page = await bills.page(db, { supplierId: station }, all, { limit: 50, offset: 0 });
    expect(page.total).toBe(3);
    expect(page.statusCounts).toMatchObject({ all: 3, posted: 2, voided: 1 });
    expect(page.totals[0]).toMatchObject({ count: 3, totalMinorUnits: '150000' });
    expect(page.rows.every((b) => b.supplierName === `محطة ${s}` && b.fillUps.length === 0)).toBe(true);
    const voided = await bills.page(db, { supplierId: station, status: 'voided' }, all, { limit: 50, offset: 0 });
    expect(voided.rows.map((b) => b.number)).toEqual([`SB-${s}-2`]);
    const search = await bills.page(db, { q: `INV-${s}` }, all, { limit: 50, offset: 0 });
    expect(search.rows.map((b) => b.number)).toEqual([`SB-${s}-1`]);
    const other = await bills.page(db, { supplierId: station }, otherOnly, { limit: 50, offset: 0 });
    expect(other.rows.map((b) => b.number)).toEqual([`SB-${s}-3`]);
    // The plain list still hides voided bills unless asked.
    expect(await bills.list(db, { supplierId: station })).toHaveLength(2);
  });

  it('pages the renewals soonest expiry first, with the expiry tabs computed in SQL like documentStatus()', async () => {
    const page = await documents.page(db, { vehicleId: vanA }, all, { limit: 50, offset: 0 });
    expect(page.total).toBe(4);
    expect(page.statusCounts).toMatchObject({ all: 4, current: 3, expired: 1, due_soon: 1, valid: 1, renewed: 1 });
    expect(page.rows.map((d) => d.expiryDate)).toEqual([...page.rows.map((d) => d.expiryDate)].sort());
    for (const d of page.rows) expect(d.daysLeft).toBe(daysBetween(today, d.expiryDate));

    const current = await documents.page(db, { vehicleId: vanA, current: true }, all, { limit: 50, offset: 0 });
    expect(current.rows.map((d) => d.status).sort()).toEqual(['due_soon', 'expired', 'valid']);
    const dueSoon = await documents.page(db, { vehicleId: vanA, status: 'due_soon' }, all, { limit: 50, offset: 0 });
    expect(dueSoon.rows.map((d) => d.kind)).toEqual(['insurance']);
    const kind = await documents.page(db, { vehicleId: vanA, kind: 'inspection' }, all, { limit: 50, offset: 0 });
    expect(kind.statusCounts).toMatchObject({ all: 2, valid: 1, renewed: 1 });
    const holder = await documents.page(db, { q: `سواق ${s}` }, all, { limit: 50, offset: 0 });
    expect(holder.rows.map((d) => [d.kind, d.holderName])).toEqual([['driver_licence', `سواق ${s}`]]);
    const plate = await documents.page(db, { q: `ف a ${s}`, current: true }, all, { limit: 50, offset: 0 });
    expect(plate.total).toBe(3);
  });

  it('pages the rent months past the old 1,000-row cap, opening on the drafts, with totals and the branch rule', async () => {
    const statuses = Array.from({ length: CHARGES }, (_, i) => chargeStatus(i));
    const count = (status: string) => statuses.filter((x) => x === status).length;
    const page = await rent.pageCharges(db, { vehicleId: vanA }, all, { limit: 200, offset: 1_000 });
    expect(page.total).toBe(CHARGES);
    expect(page.rows).toHaveLength(CHARGES - 1_000);
    expect(page.statusCounts).toMatchObject({ all: CHARGES, draft: count('draft'), posted: count('posted'), voided: count('voided'), skipped: count('skipped') });
    expect(page.totals[0]?.totalMinorUnits).toBe(String((count('draft') + count('posted')) * 1_000));

    const drafts = await rent.pageCharges(db, { q: s, status: 'draft' }, all, { limit: 50, offset: 0 });
    expect(drafts.total).toBe(count('draft') + 1);
    expect(drafts.rows.every((c) => c.status === 'draft')).toBe(true);
    const dated = await rent.pageCharges(db, { vehicleId: vanA, fromDate: dayOffset(-2), toDate: today }, all, { limit: 50, offset: 0 });
    expect(dated.rows.map((c) => c.dueDate)).toEqual([today, dayOffset(-1), dayOffset(-2)]);
    const other = await rent.pageCharges(db, { q: s }, otherOnly, { limit: 50, offset: 0 });
    expect(other.rows.map((c) => c.number)).toEqual([`RT-${s}-b`]);
    expect(await rent.listCharges(db, { vehicleId: vanA })).toHaveLength(CHARGES);
  });

  it('pages the rent contracts by status, vehicle, lessor and search, a branch user seeing his own', async () => {
    const page = await rent.pageContracts(db, { supplierId: lessor }, all, { limit: 50, offset: 0 });
    expect(page.total).toBe(3);
    expect(page.statusCounts).toMatchObject({ all: 3, active: 1, ended: 1, paused: 1 });
    expect(page.rows.map((c) => c.number)).toEqual([`VR-${s}-b`, `VR-${s}-a`, `VR-${s}-old`]);
    expect(page.rows[1]?.monthlyAmount.amountMinorUnits).toBe('300000');
    const ended = await rent.pageContracts(db, { vehicleId: vanA, status: 'ended' }, all, { limit: 50, offset: 0 });
    expect(ended.rows.map((c) => c.number)).toEqual([`VR-${s}-old`]);
    const search = await rent.pageContracts(db, { q: `REF-${s}` }, all, { limit: 50, offset: 0 });
    expect(search.rows.map((c) => c.number)).toEqual([`VR-${s}-a`]);
    const other = await rent.pageContracts(db, { supplierId: lessor }, otherOnly, { limit: 50, offset: 0 });
    expect(other.rows.map((c) => c.number)).toEqual([`VR-${s}-b`]);
  });

  it("pages a vehicle's odometer log past the old 500-row cap, by source and search", async () => {
    const page = await vehicles.odometerPage(db, vanA, {}, all, { limit: 50, offset: 500 });
    expect(page.total).toBe(READINGS);
    expect(page.rows).toHaveLength(READINGS - 500);
    expect(page.statusCounts).toMatchObject({ all: READINGS, manual: READINGS / 2, fuel: READINGS / 2 });
    const first = await vehicles.odometerPage(db, vanA, {}, all, { limit: 2, offset: 0 });
    expect(first.rows.map((r) => r.reading)).toEqual([1000 + (READINGS - 1) * 10, 1000 + (READINGS - 2) * 10]);
    const manual = await vehicles.odometerPage(db, vanA, { status: 'manual' }, all, { limit: 200, offset: 0 });
    expect(manual.rows.every((r) => r.source === 'manual')).toBe(true);
    const search = await vehicles.odometerPage(db, vanA, { q: `FL-${s}` }, all, { limit: 50, offset: 0 });
    expect(search.rows.map((r) => r.reading)).toEqual([1110]);
    expect(await vehicles.odometerLog(db, vanA)).toHaveLength(READINGS);
  });
});
