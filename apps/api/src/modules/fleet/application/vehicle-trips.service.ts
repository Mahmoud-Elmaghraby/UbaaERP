import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { sql, type Kysely, type RawBuilder } from 'kysely';
import type {
  CreateVehicleTripDto,
  MarkTripDeliveryDto,
  TripDeliveryCandidateDto,
  TripDeliveryCandidateQueryDto,
  TripDeliveryDto,
  TripOutDto,
  TripReturnDto,
  UpdateVehicleTripDto,
  VehicleTripDto,
  VehicleTripQueryDto,
} from '@erp-platform/contracts';
import type { TenantDatabase } from '../../../database/tenant/kysely-client';
import { withTransaction } from '../../../database/tenant/transaction.util';
import { BusinessRuleError } from '../../../shared/errors/domain-errors';
import { entityNotFound } from '../../../shared/errors/entity-errors';
import { toIsoDay } from '../../../shared/time/document-date-guard';
import { pageDocuments, type DocumentListSpec, type DocumentPage } from '../../../shared/list-scope/paged-documents';
import type { ListScope } from '../../../shared/list-scope/list-scope';
import { localIsoDate } from '../../../shared/time/local-date';
import { FeatureAvailabilityService } from '../../../shared/plans/feature-availability.service';
import { FEATURE_KEYS } from '../../../shared/plans/feature-catalog';
import { NumberingSequencesService } from '../../settings/application/services/numbering-sequences.service';
import { currentDriver } from './vehicle-fuel.service';
import { VehiclesService } from './vehicles.service';
import {
  blockingTrip,
  markAllowed,
  pendingAfter,
  TRIP_STATUS_AR,
  tripAllows,
  tripDistance,
  type TripAction,
  type TripDeliveryResult,
  type TripStatus,
} from '../domain/trip-rules';

const NUMBERING = 'vehicle_trip';

export interface TripActor {
  schema: string;
  userId: string | null;
  /** fleet.trips.drive without fleet.trips.manage: only the trips this user drives. */
  ownTripsOnly: boolean;
}

type TripRow = Awaited<ReturnType<ReturnType<typeof tripQuery>['executeTakeFirstOrThrow']>>;

/**
 * Vehicle trips (TR-, migration 0163, owner's design 2026-11-30): a movement log with optional delivery notes and a
 * printed manifest. A trip is planned (vehicle, date, driver, helper, rep, route, purpose, notes loaded in order),
 * goes out (time + odometer, which joins the vehicle's odometer log as source 'trip'), and comes back (time +
 * odometer) once every note is marked delivered or returned. Marking moves no stock and no money: goods brought back
 * are returned through a sales return as before; collection stays on receipts / «collect now». A driver holding only
 * fleet.trips.drive sees, takes out, marks and brings back his own trips.
 */
@Injectable()
export class VehicleTripsService {
  constructor(
    private readonly numbering: NumberingSequencesService,
    private readonly vehicles: VehiclesService,
    private readonly features: FeatureAvailabilityService,
  ) {}

  async list(db: Kysely<TenantDatabase>, query: VehicleTripQueryDto, actor: TripActor): Promise<VehicleTripDto[]> {
    let q = tripQuery(db);
    if (actor.ownTripsOnly) {
      const own = await ownEmployeeId(db, actor.userId);
      if (!own) return [];
      q = q.where('t.driver_employee_id', '=', own);
    }
    if (query.vehicleId) q = q.where('t.vehicle_id', '=', query.vehicleId);
    if (query.status) q = q.where('t.status', '=', query.status);
    if (query.driverEmployeeId) q = q.where('t.driver_employee_id', '=', query.driverEmployeeId);
    const from = query.fromDate ?? query.from;
    const to = query.toDate ?? query.to;
    if (from) q = q.where('t.trip_date', '>=', from);
    if (to) q = q.where('t.trip_date', '<=', to);
    const rows = await q.orderBy('t.trip_date', 'desc').orderBy('t.number', 'desc').execute();
    const counts = await countsOf(db, rows.map((r) => r.id));
    return rows.map((row) => toTripDto(row, counts.get(row.id)));
  }

  /**
   * One page of the trips (gap #59): status tab, vehicle, driver, trip date, branch (the user's branches in SQL),
   * search. A driver without fleet.trips.manage only ever gets his own trips, as in the plain list.
   */
  async page(
    db: Kysely<TenantDatabase>,
    query: VehicleTripQueryDto,
    actor: TripActor,
    scope: ListScope,
    paging: { limit: number; offset: number },
  ): Promise<DocumentPage<VehicleTripDto>> {
    const narrow: RawBuilder<boolean>[] = [];
    if (actor.ownTripsOnly) {
      const own = await ownEmployeeId(db, actor.userId);
      narrow.push(own ? sql<boolean>`d.driver_employee_id = ${own}::uuid` : sql<boolean>`FALSE`);
    }
    if (query.vehicleId) narrow.push(sql<boolean>`d.vehicle_id = ${query.vehicleId}::uuid`);
    if (query.driverEmployeeId) narrow.push(sql<boolean>`d.driver_employee_id = ${query.driverEmployeeId}::uuid`);
    const result = await pageDocuments<TripRow>(
      db,
      TRIP_LIST,
      { status: query.status, fromDate: query.fromDate ?? query.from, toDate: query.toDate ?? query.to, branchId: query.branchId, q: query.q, narrow },
      scope,
      paging,
    );
    const counts = await countsOf(db, result.rows.map((r) => r.id));
    return { ...result, rows: result.rows.map((row) => toTripDto(row, counts.get(row.id))) };
  }

  async get(db: Kysely<TenantDatabase>, id: string, actor?: TripActor): Promise<VehicleTripDto> {
    const row = await tripQuery(db).where('t.id', '=', id).executeTakeFirst();
    if (!row) throw entityNotFound('VEHICLE_TRIP', id);
    if (actor?.ownTripsOnly) await assertOwnTrip(db, actor, row);
    const deliveries = await deliveriesOf(db, id);
    const counts = await countsOf(db, [id]);
    return { ...toTripDto(row, counts.get(id)), deliveries };
  }

  async create(db: Kysely<TenantDatabase>, input: CreateVehicleTripDto, actor: TripActor): Promise<VehicleTripDto> {
    const id = randomUUID();
    await withTransaction(db, async (trx) => {
      const vehicle = await activeVehicle(trx, input.vehicleId);
      const current = await currentDriver(trx, vehicle.id);
      const driver = await resolvePerson(
        trx,
        input.driverEmployeeId !== undefined ? input.driverEmployeeId : (current?.employee_id ?? null),
        input.driverName ?? (input.driverEmployeeId === undefined ? (current?.driver_name ?? null) : null),
      );
      if (!driver.name) throw new BusinessRuleError('A driver is needed.', { code: 'FLEET.TRIP_DRIVER_REQUIRED' });
      const helper = await resolvePerson(trx, input.helperEmployeeId ?? null, input.helperName ?? null);
      const salesRepId = input.salesRepId !== undefined ? input.salesRepId : await vanRepOf(trx, vehicle.warehouse_id);
      if (input.salesRepId) await assertRep(trx, input.salesRepId);
      const number = await this.numbering.allocateNext(trx, NUMBERING, null);
      await trx
        .insertInto('vehicle_trips')
        .values({
          id,
          number: number.formatted,
          vehicle_id: vehicle.id,
          branch_id: vehicle.branch_id,
          trip_date: input.tripDate,
          driver_employee_id: driver.employeeId,
          driver_name: driver.name,
          helper_employee_id: helper.employeeId,
          helper_name: helper.name,
          sales_rep_id: salesRepId ?? null,
          route: input.route ?? null,
          purpose: input.purpose ?? null,
          notes: input.notes ?? null,
          created_by: actor.userId,
        })
        .execute();
      if (input.deliveryIds && input.deliveryIds.length > 0) {
        await this.load(trx, { id, number: number.formatted, branch_id: vehicle.branch_id }, input.deliveryIds, actor);
      }
    });
    return this.get(db, id);
  }

  async update(db: Kysely<TenantDatabase>, id: string, input: UpdateVehicleTripDto): Promise<VehicleTripDto> {
    await withTransaction(db, async (trx) => {
      const trip = await lockTrip(trx, id);
      const onlyNotes = Object.entries(input).every(([key, value]) => key === 'notes' || value === undefined);
      assertAllows(trip, onlyNotes ? 'notes' : 'edit');
      const driver =
        input.driverEmployeeId !== undefined || input.driverName !== undefined
          ? await resolvePerson(trx, input.driverEmployeeId ?? null, input.driverName ?? null)
          : undefined;
      if (driver && !driver.name) throw new BusinessRuleError('A driver is needed.', { code: 'FLEET.TRIP_DRIVER_REQUIRED' });
      const helper =
        input.helperEmployeeId !== undefined || input.helperName !== undefined
          ? await resolvePerson(trx, input.helperEmployeeId ?? null, input.helperName ?? null)
          : undefined;
      if (input.salesRepId) await assertRep(trx, input.salesRepId);
      await trx
        .updateTable('vehicle_trips')
        .set({
          ...(input.tripDate !== undefined ? { trip_date: input.tripDate } : {}),
          ...(driver ? { driver_employee_id: driver.employeeId, driver_name: driver.name! } : {}),
          ...(helper ? { helper_employee_id: helper.employeeId, helper_name: helper.name } : {}),
          ...(input.salesRepId !== undefined ? { sales_rep_id: input.salesRepId } : {}),
          ...(input.route !== undefined ? { route: input.route } : {}),
          ...(input.purpose !== undefined ? { purpose: input.purpose } : {}),
          ...(input.notes !== undefined ? { notes: input.notes } : {}),
          updated_at: new Date(),
        })
        .where('id', '=', id)
        .execute();
    });
    return this.get(db, id);
  }

  /** The vehicle leaves: time and odometer (the reading joins the vehicle's log). */
  async takeOut(db: Kysely<TenantDatabase>, id: string, input: TripOutDto, actor: TripActor): Promise<VehicleTripDto> {
    await withTransaction(db, async (trx) => {
      const trip = await lockTrip(trx, id);
      if (actor.ownTripsOnly) await assertOwnTrip(trx, actor, trip);
      assertAllows(trip, 'out');
      const vehicle = await activeVehicle(trx, trip.vehicle_id);
      const busy = await trx.selectFrom('vehicle_trips').select('number').where('vehicle_id', '=', vehicle.id).where('status', '=', 'out').executeTakeFirst();
      if (busy) throw new BusinessRuleError('The vehicle is out.', { code: 'FLEET.TRIP_VEHICLE_OUT', params: { plate: vehicle.plate_number, number: busy.number } });
      const outAt = input.outAt ?? new Date();
      const odometer = input.odometerOut ?? null;
      if (odometer !== null) {
        await this.vehicles.recordReading(trx, vehicle.id, { readingDate: localIsoDate(outAt), reading: odometer, source: 'trip', sourceId: id, notes: trip.number }, actor.userId);
      }
      await trx
        .updateTable('vehicle_trips')
        .set({ status: 'out', out_at: outAt, odometer_out: odometer === null ? null : String(odometer), out_by: actor.userId, updated_at: new Date() })
        .where('id', '=', id)
        .execute();
    });
    return this.get(db, id);
  }

  /** The vehicle is back: time, odometer, the last marks; every delivery note must be delivered or returned. */
  async bringBack(db: Kysely<TenantDatabase>, id: string, input: TripReturnDto, actor: TripActor): Promise<VehicleTripDto> {
    await withTransaction(db, async (trx) => {
      const trip = await lockTrip(trx, id);
      if (actor.ownTripsOnly) await assertOwnTrip(trx, actor, trip);
      assertAllows(trip, 'return');
      const inAt = input.inAt ?? new Date();
      if (trip.out_at && inAt.getTime() < new Date(trip.out_at).getTime()) {
        throw new BusinessRuleError('Back before it left.', { code: 'FLEET.TRIP_IN_BEFORE_OUT' });
      }
      const odometer = input.odometerIn ?? null;
      const odometerOut = trip.odometer_out === null ? null : Number(trip.odometer_out);
      if (odometer !== null && odometerOut !== null && odometer < odometerOut) {
        throw new BusinessRuleError('Odometer below the start.', { code: 'FLEET.TRIP_ODOMETER_IN_BELOW_OUT', params: { in: odometer, out: odometerOut } });
      }
      const loaded = await trx.selectFrom('vehicle_trip_deliveries').select(['delivery_id', 'result']).where('trip_id', '=', id).execute();
      const marks = input.results ?? [];
      for (const mark of marks) {
        if (!loaded.some((l) => l.delivery_id === mark.deliveryId)) {
          throw new BusinessRuleError('Not on this trip.', { code: 'FLEET.TRIP_DELIVERY_NOT_ON_TRIP', params: { number: trip.number } });
        }
      }
      const pending = pendingAfter(
        loaded.map((l) => ({ deliveryId: l.delivery_id, result: l.result as TripDeliveryResult })),
        marks,
      );
      if (pending > 0) throw new BusinessRuleError('Deliveries still pending.', { code: 'FLEET.TRIP_DELIVERIES_PENDING', params: { count: pending } });
      for (const mark of marks) await setResult(trx, id, mark.deliveryId, mark.result, mark.note ?? null, actor);
      if (odometer !== null) {
        await this.vehicles.recordReading(trx, trip.vehicle_id, { readingDate: localIsoDate(inAt), reading: odometer, source: 'trip', sourceId: id, notes: trip.number }, actor.userId);
      }
      await trx
        .updateTable('vehicle_trips')
        .set({
          status: 'returned',
          in_at: inAt,
          odometer_in: odometer === null ? null : String(odometer),
          in_by: actor.userId,
          ...(input.notes !== undefined ? { notes: input.notes } : {}),
          updated_at: new Date(),
        })
        .where('id', '=', id)
        .execute();
    });
    return this.get(db, id);
  }

  async cancel(db: Kysely<TenantDatabase>, id: string, reason: string): Promise<VehicleTripDto> {
    await withTransaction(db, async (trx) => {
      const trip = await lockTrip(trx, id);
      assertAllows(trip, 'cancel');
      await trx.updateTable('vehicle_trips').set({ status: 'cancelled', cancel_reason: reason, updated_at: new Date() }).where('id', '=', id).execute();
    });
    return this.get(db, id);
  }

  async addDeliveries(db: Kysely<TenantDatabase>, id: string, deliveryIds: string[], actor: TripActor): Promise<VehicleTripDto> {
    await withTransaction(db, async (trx) => {
      const trip = await lockTrip(trx, id);
      await this.load(trx, trip, deliveryIds, actor);
    });
    return this.get(db, id);
  }

  async removeDelivery(db: Kysely<TenantDatabase>, id: string, deliveryId: string): Promise<VehicleTripDto> {
    await withTransaction(db, async (trx) => {
      const trip = await lockTrip(trx, id);
      if (!tripAllows(trip.status as TripStatus, 'load')) {
        throw new BusinessRuleError('The trip has left.', { code: 'FLEET.TRIP_DELIVERIES_LOCKED', params: { number: trip.number } });
      }
      const removed = await trx.deleteFrom('vehicle_trip_deliveries').where('trip_id', '=', id).where('delivery_id', '=', deliveryId).executeTakeFirst();
      if (Number(removed.numDeletedRows) === 0) {
        throw new BusinessRuleError('Not on this trip.', { code: 'FLEET.TRIP_DELIVERY_NOT_ON_TRIP', params: { number: trip.number } });
      }
      // Close the gap in the loading order.
      const rest = await trx.selectFrom('vehicle_trip_deliveries').select('id').where('trip_id', '=', id).orderBy('sequence').execute();
      for (const [index, row] of rest.entries()) {
        await trx.updateTable('vehicle_trip_deliveries').set({ sequence: index + 1 }).where('id', '=', row.id).execute();
      }
    });
    return this.get(db, id);
  }

  async markDelivery(db: Kysely<TenantDatabase>, id: string, deliveryId: string, input: MarkTripDeliveryDto, actor: TripActor): Promise<VehicleTripDto> {
    await withTransaction(db, async (trx) => {
      const trip = await lockTrip(trx, id);
      if (actor.ownTripsOnly) await assertOwnTrip(trx, actor, trip);
      if (!markAllowed(trip.status as TripStatus, input.result)) {
        throw new BusinessRuleError('Not now.', { code: 'FLEET.TRIP_STATUS', params: { number: trip.number, status: TRIP_STATUS_AR[trip.status as TripStatus] } });
      }
      const updated = await setResult(trx, id, deliveryId, input.result, input.note ?? null, actor);
      if (!updated) throw new BusinessRuleError('Not on this trip.', { code: 'FLEET.TRIP_DELIVERY_NOT_ON_TRIP', params: { number: trip.number } });
    });
    return this.get(db, id);
  }

  /** Confirmed delivery notes from the vehicle's branch's warehouses that no live trip holds. */
  async candidates(db: Kysely<TenantDatabase>, query: TripDeliveryCandidateQueryDto): Promise<TripDeliveryCandidateDto[]> {
    const vehicle = await db.selectFrom('vehicles').select(['id', 'branch_id']).where('id', '=', query.vehicleId).executeTakeFirst();
    if (!vehicle) throw entityNotFound('VEHICLE', query.vehicleId);
    let q = db
      .selectFrom('deliveries as d')
      .innerJoin('warehouses as w', 'w.id', 'd.warehouse_id')
      .leftJoin('sales_orders as so', 'so.id', 'd.sales_order_id')
      .leftJoin('customers as c', 'c.id', 'so.customer_id')
      .select(['d.id', 'd.delivery_number', 'd.delivery_date', 'so.so_number', 'c.name as customer_name', 'w.name as warehouse_name'])
      .where('d.status', '=', 'confirmed')
      .where('w.branch_id', '=', vehicle.branch_id)
      .where((eb) =>
        eb.not(
          eb.exists(
            eb
              .selectFrom('vehicle_trip_deliveries as td')
              .innerJoin('vehicle_trips as t', 't.id', 'td.trip_id')
              .select('td.id')
              .whereRef('td.delivery_id', '=', 'd.id')
              .where((w) => w.or([w('t.status', 'in', ['planned', 'out']), w.and([w('t.status', '=', 'returned'), w('td.result', '=', 'delivered')])])),
          ),
        ),
      );
    if (query.search) {
      const like = `%${query.search}%`;
      q = q.where((eb) => eb.or([eb('d.delivery_number', 'ilike', like), eb('c.name', 'ilike', like), eb('so.so_number', 'ilike', like)]));
    }
    const rows = await q.orderBy('d.delivery_date', 'desc').orderBy('d.delivery_number', 'desc').limit(200).execute();
    return rows.map((r) => ({
      id: r.id,
      number: r.delivery_number,
      deliveryDate: r.delivery_date ? toIsoDay(r.delivery_date) : null,
      salesOrderNumber: r.so_number ?? null,
      customerName: r.customer_name ?? null,
      warehouseName: r.warehouse_name ?? null,
    }));
  }

  // ── helpers ────────────────────────────────────────────────────────────────

  /** Loads confirmed delivery notes on a planned trip, after the ones already there. */
  private async load(trx: Kysely<TenantDatabase>, trip: { id: string; number: string; branch_id: string; status?: string }, deliveryIds: string[], actor: TripActor): Promise<void> {
    if (trip.status !== undefined && !tripAllows(trip.status as TripStatus, 'load')) {
      throw new BusinessRuleError('The trip has left.', { code: 'FLEET.TRIP_DELIVERIES_LOCKED', params: { number: trip.number } });
    }
    if (!(await this.features.isEnabled(trx, actor.schema, FEATURE_KEYS.SALES_DELIVERIES))) {
      throw new BusinessRuleError('Deliveries are off.', { code: 'FLEET.TRIP_DELIVERIES_OFF' });
    }
    const ids = [...new Set(deliveryIds)];
    const deliveries = await trx
      .selectFrom('deliveries as d')
      .innerJoin('warehouses as w', 'w.id', 'd.warehouse_id')
      .select(['d.id', 'd.delivery_number', 'd.status', 'w.branch_id'])
      .where('d.id', 'in', ids)
      .forUpdate('d')
      .execute();
    const existing = await trx.selectFrom('vehicle_trip_deliveries').select(['delivery_id', 'sequence']).where('trip_id', '=', trip.id).execute();
    let sequence = existing.reduce((max, r) => Math.max(max, r.sequence), 0);
    for (const deliveryId of ids) {
      const delivery = deliveries.find((d) => d.id === deliveryId);
      if (!delivery) throw entityNotFound('DELIVERY', deliveryId);
      if (existing.some((e) => e.delivery_id === deliveryId)) continue;
      if (delivery.status !== 'confirmed') {
        throw new BusinessRuleError('Delivery not confirmed.', { code: 'FLEET.TRIP_DELIVERY_NOT_CONFIRMED', params: { number: delivery.delivery_number } });
      }
      if (delivery.branch_id !== trip.branch_id) {
        throw new BusinessRuleError('Other branch.', { code: 'FLEET.TRIP_DELIVERY_OTHER_BRANCH', params: { number: delivery.delivery_number } });
      }
      const holders = await trx
        .selectFrom('vehicle_trip_deliveries as td')
        .innerJoin('vehicle_trips as t', 't.id', 'td.trip_id')
        .select(['t.number', 't.status', 'td.result'])
        .where('td.delivery_id', '=', deliveryId)
        .where('td.trip_id', '<>', trip.id)
        .execute();
      const holder = blockingTrip(holders.map((h) => ({ ...h, tripStatus: h.status as TripStatus, result: h.result as TripDeliveryResult })));
      if (holder) {
        throw new BusinessRuleError('On another trip.', { code: 'FLEET.TRIP_DELIVERY_ON_TRIP', params: { number: delivery.delivery_number, trip: holder.number } });
      }
      sequence += 1;
      await trx.insertInto('vehicle_trip_deliveries').values({ id: randomUUID(), trip_id: trip.id, delivery_id: deliveryId, sequence }).execute();
    }
  }
}

// ── queries & mapping ─────────────────────────────────────────────────────────

/** The trips list in SQL (gap #59); `d` = vehicle_trips, with tripQuery()'s joins and columns. */
const TRIP_LIST: DocumentListSpec = {
  from: 'vehicle_trips d JOIN vehicles v ON v.id = d.vehicle_id LEFT JOIN sales_reps r ON r.id = d.sales_rep_id',
  extraColumns: 'v.code AS vehicle_code, v.plate_number AS vehicle_plate, r.name AS sales_rep_name',
  dateExpr: 'd.trip_date',
  branchColumn: 'd.branch_id',
  searchColumns: ['d.number', 'v.plate_number', 'v.code', 'd.driver_name', 'd.helper_name', 'd.route', 'r.name'],
  orderBy: 'd.trip_date DESC, d.number DESC, d.id DESC',
};

function tripQuery(db: Kysely<TenantDatabase>) {
  return db
    .selectFrom('vehicle_trips as t')
    .innerJoin('vehicles as v', 'v.id', 't.vehicle_id')
    .leftJoin('sales_reps as r', 'r.id', 't.sales_rep_id')
    .selectAll('t')
    .select(['v.code as vehicle_code', 'v.plate_number as vehicle_plate', 'r.name as sales_rep_name']);
}

type Counts = { total: number; delivered: number; returned: number };

async function countsOf(db: Kysely<TenantDatabase>, tripIds: string[]): Promise<Map<string, Counts>> {
  const map = new Map<string, Counts>();
  if (tripIds.length === 0) return map;
  const rows = await db
    .selectFrom('vehicle_trip_deliveries')
    .select(['trip_id', 'result', (eb) => eb.fn.countAll<string>().as('n')])
    .where('trip_id', 'in', tripIds)
    .groupBy(['trip_id', 'result'])
    .execute();
  for (const row of rows) {
    const c = map.get(row.trip_id) ?? { total: 0, delivered: 0, returned: 0 };
    const n = Number(row.n);
    c.total += n;
    if (row.result === 'delivered') c.delivered += n;
    if (row.result === 'returned') c.returned += n;
    map.set(row.trip_id, c);
  }
  return map;
}

export async function deliveriesOf(db: Kysely<TenantDatabase>, tripId: string): Promise<TripDeliveryDto[]> {
  const rows = await db
    .selectFrom('vehicle_trip_deliveries as td')
    .innerJoin('deliveries as d', 'd.id', 'td.delivery_id')
    .leftJoin('warehouses as w', 'w.id', 'd.warehouse_id')
    .leftJoin('sales_orders as so', 'so.id', 'd.sales_order_id')
    .leftJoin('customers as c', 'c.id', 'so.customer_id')
    .select([
      'td.id',
      'td.delivery_id',
      'td.sequence',
      'td.result',
      'td.result_note',
      'td.marked_at',
      'd.delivery_number',
      'd.delivery_date',
      'so.so_number',
      'c.name as customer_name',
      'c.phone as customer_phone',
      'c.address as customer_address',
      'w.name as warehouse_name',
    ])
    .where('td.trip_id', '=', tripId)
    .orderBy('td.sequence')
    .execute();
  return rows.map((r) => ({
    id: r.id,
    deliveryId: r.delivery_id,
    deliveryNumber: r.delivery_number,
    deliveryDate: r.delivery_date ? toIsoDay(r.delivery_date) : null,
    salesOrderNumber: r.so_number ?? null,
    customerName: r.customer_name ?? null,
    customerPhone: r.customer_phone ?? null,
    customerAddress: r.customer_address ?? null,
    warehouseName: r.warehouse_name ?? null,
    sequence: r.sequence,
    result: r.result as TripDeliveryResult,
    resultNote: r.result_note,
    markedAt: r.marked_at,
  }));
}

function toTripDto(row: TripRow, counts: Counts | undefined): VehicleTripDto {
  const odometerOut = row.odometer_out === null ? null : Number(row.odometer_out);
  const odometerIn = row.odometer_in === null ? null : Number(row.odometer_in);
  return {
    id: row.id,
    number: row.number,
    vehicleId: row.vehicle_id,
    vehicleCode: row.vehicle_code,
    vehiclePlate: row.vehicle_plate,
    branchId: row.branch_id,
    tripDate: toIsoDay(row.trip_date),
    driverEmployeeId: row.driver_employee_id,
    driverName: row.driver_name,
    helperEmployeeId: row.helper_employee_id,
    helperName: row.helper_name,
    salesRepId: row.sales_rep_id,
    salesRepName: row.sales_rep_name ?? null,
    route: row.route,
    purpose: row.purpose,
    status: row.status as TripStatus,
    outAt: row.out_at,
    odometerOut,
    inAt: row.in_at,
    odometerIn,
    distanceKm: tripDistance(odometerOut, odometerIn),
    cancelReason: row.cancel_reason,
    notes: row.notes,
    deliveryCount: counts?.total ?? 0,
    deliveredCount: counts?.delivered ?? 0,
    returnedCount: counts?.returned ?? 0,
    createdAt: row.created_at,
  };
}

async function lockTrip(trx: Kysely<TenantDatabase>, id: string) {
  const row = await trx.selectFrom('vehicle_trips').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
  if (!row) throw entityNotFound('VEHICLE_TRIP', id);
  return row;
}

function assertAllows(trip: { number: string; status: string }, action: TripAction): void {
  if (!tripAllows(trip.status as TripStatus, action)) {
    throw new BusinessRuleError(`The trip can't ${action} now.`, {
      code: 'FLEET.TRIP_STATUS',
      params: { number: trip.number, status: TRIP_STATUS_AR[trip.status as TripStatus] ?? trip.status },
    });
  }
}

async function activeVehicle(trx: Kysely<TenantDatabase>, id: string) {
  const row = await trx.selectFrom('vehicles').select(['id', 'plate_number', 'status', 'branch_id', 'warehouse_id']).where('id', '=', id).executeTakeFirst();
  if (!row) throw entityNotFound('VEHICLE', id);
  if (row.status !== 'active') throw new BusinessRuleError('The vehicle is not active.', { code: 'FLEET.TRIP_VEHICLE_NOT_ACTIVE', params: { plate: row.plate_number } });
  return row;
}

/** An employee (the name comes from HR unless given), else just a name. */
async function resolvePerson(trx: Kysely<TenantDatabase>, employeeId: string | null, name: string | null): Promise<{ employeeId: string | null; name: string | null }> {
  if (!employeeId) return { employeeId: null, name: name?.trim() || null };
  const employee = await trx.selectFrom('employees').select(['id', 'full_name']).where('id', '=', employeeId).executeTakeFirst();
  if (!employee) throw entityNotFound('EMPLOYEE', employeeId);
  return { employeeId: employee.id, name: name?.trim() || employee.full_name };
}

async function vanRepOf(trx: Kysely<TenantDatabase>, warehouseId: string | null): Promise<string | null> {
  if (!warehouseId) return null;
  const rep = await trx.selectFrom('sales_reps').select('id').where('van_warehouse_id', '=', warehouseId).where('is_active', '=', true).executeTakeFirst();
  return rep?.id ?? null;
}

async function assertRep(trx: Kysely<TenantDatabase>, id: string): Promise<void> {
  const rep = await trx.selectFrom('sales_reps').select('id').where('id', '=', id).executeTakeFirst();
  if (!rep) throw entityNotFound('SALES_REP', id);
}

async function ownEmployeeId(db: Kysely<TenantDatabase>, userId: string | null): Promise<string | null> {
  if (!userId) return null;
  const employee = await db.selectFrom('employees').select('id').where('user_id', '=', userId).executeTakeFirst();
  return employee?.id ?? null;
}

async function assertOwnTrip(db: Kysely<TenantDatabase>, actor: TripActor, trip: { number: string; driver_employee_id: string | null }): Promise<void> {
  const own = await ownEmployeeId(db, actor.userId);
  if (!own || own !== trip.driver_employee_id) {
    throw new BusinessRuleError('Not your trip.', { code: 'FLEET.TRIP_NOT_YOUR_TRIP', params: { number: trip.number } });
  }
}

async function setResult(
  trx: Kysely<TenantDatabase>,
  tripId: string,
  deliveryId: string,
  result: TripDeliveryResult,
  note: string | null,
  actor: TripActor,
): Promise<boolean> {
  const updated = await trx
    .updateTable('vehicle_trip_deliveries')
    .set({ result, result_note: note, marked_at: result === 'pending' ? null : new Date(), marked_by: result === 'pending' ? null : actor.userId })
    .where('trip_id', '=', tripId)
    .where('delivery_id', '=', deliveryId)
    .executeTakeFirst();
  return Number(updated.numUpdatedRows) > 0;
}
