import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { sql, type Kysely, type RawBuilder } from 'kysely';
import type {
  CreateVehicleFuelLogDto,
  VehicleFuelDefaultsDto,
  VehicleFuelLogDto,
  VehicleFuelLogQueryDto,
  VehicleFuelSummaryDto,
  VehicleFuelSummaryQueryDto,
  VoidFleetCostDto,
} from '@erp-platform/contracts';
import type { TenantDatabase } from '../../../database/tenant/kysely-client';
import { withTransaction } from '../../../database/tenant/transaction.util';
import { BusinessRuleError } from '../../../shared/errors/domain-errors';
import { entityNotFound } from '../../../shared/errors/entity-errors';
import { assertDocumentDate, toIsoDay } from '../../../shared/time/document-date-guard';
import { localIsoDate } from '../../../shared/time/local-date';
import { pageDocuments, type DocumentListSpec, type DocumentPage } from '../../../shared/list-scope/paged-documents';
import type { ListScope } from '../../../shared/list-scope/list-scope';
import { lockRowsForUpdate } from '../../../shared/persistence/row-locks';
import { NumberingSequencesService } from '../../settings/application/services/numbering-sequences.service';
import { fillEconomy, fuelTotals, type FuelFill } from '../domain/fuel-economy';
import { FleetMoneyService, voidDateFor, type FleetActor } from './fleet-money.service';
import { refreshVehicleOdometer, VehiclesService } from './vehicles.service';

const NUMBERING = 'vehicle_fuel_log';

export interface FuelActor extends FleetActor {
  /**
   * A driver holding only fleet.fuel.record: he records fuel for the vehicle he currently drives, paid from his
   * own custody or on a station's account. False for whoever holds fleet.services.manage.
   */
  ownVehicleOnly: boolean;
}

/**
 * The fuel log (FL-, migration 0161 — owner's design 2026-11-30): litres, amount, odometer (joins the odometer
 * log as source 'fuel'), station, driver. Paid from a treasury (default: the vehicle's current driver's custody)
 * it is posted at once — Dr the fuel item / Cr the treasury, on the vehicle's cost centre — through the
 * 'fleet.cost.posted' outbox event. On account at a station (a supplier) it posts nothing: the station's bill
 * (StationBillsService) does. Corrected by voiding (mirror entry; refused while on a station's bill).
 */
@Injectable()
export class VehicleFuelService {
  constructor(
    private readonly numbering: NumberingSequencesService,
    private readonly vehicles: VehiclesService,
    private readonly money: FleetMoneyService,
  ) {}

  async list(db: Kysely<TenantDatabase>, query: VehicleFuelLogQueryDto): Promise<VehicleFuelLogDto[]> {
    let q = fuelQuery(db);
    if (query.vehicleId) q = q.where('f.vehicle_id', '=', query.vehicleId);
    if (query.supplierId) q = q.where('f.supplier_id', '=', query.supplierId);
    const from = query.fromDate ?? query.from;
    const to = query.toDate ?? query.to;
    if (from) q = q.where('f.fuel_date', '>=', from);
    if (to) q = q.where('f.fuel_date', '<=', to);
    if (query.unbilled) q = q.where('f.payment_method', '=', 'account').where('f.station_bill_id', 'is', null).where('f.status', '=', 'posted');
    else if (!query.includeVoided) q = q.where('f.status', '=', 'posted');
    const rows = await q.orderBy('f.fuel_date', 'desc').orderBy('f.created_at', 'desc').execute();
    return this.withEconomy(db, rows);
  }

  /**
   * One page of the fuel log (gap #59): tab = posted / voided, or `unbilled` (on a station's account, not on a bill
   * yet); vehicle, station, date, branch (the user's branches in SQL), search; totals of the posted fill-ups.
   */
  async page(
    db: Kysely<TenantDatabase>,
    query: VehicleFuelLogQueryDto,
    scope: ListScope,
    paging: { limit: number; offset: number },
  ): Promise<DocumentPage<VehicleFuelLogDto>> {
    const narrow: RawBuilder<boolean>[] = [];
    if (query.vehicleId) narrow.push(sql<boolean>`d.vehicle_id = ${query.vehicleId}::uuid`);
    const extra = query.unbilled ? [sql<boolean>`${sql.raw(UNBILLED)}`] : [];
    const result = await pageDocuments<FuelRow>(
      db,
      FUEL_LIST,
      {
        status: query.status,
        partyId: query.supplierId,
        fromDate: query.fromDate ?? query.from,
        toDate: query.toDate ?? query.to,
        branchId: query.branchId,
        q: query.q,
        extra,
        narrow,
      },
      scope,
      paging,
    );
    return { ...result, rows: await this.withEconomy(db, result.rows) };
  }

  async listByIds(db: Kysely<TenantDatabase>, ids: readonly string[]): Promise<VehicleFuelLogDto[]> {
    if (ids.length === 0) return [];
    const rows = await fuelQuery(db).where('f.id', 'in', [...ids]).orderBy('f.fuel_date').orderBy('f.created_at').execute();
    return this.withEconomy(db, rows);
  }

  async get(db: Kysely<TenantDatabase>, id: string): Promise<VehicleFuelLogDto> {
    const row = await fuelQuery(db).where('f.id', '=', id).executeTakeFirst();
    if (!row) throw entityNotFound('VEHICLE_FUEL_LOG', id);
    const [dto] = await this.withEconomy(db, [row]);
    return dto!;
  }

  /** The fuel form's defaults for a vehicle: its current driver and that driver's active custody. */
  async defaults(db: Kysely<TenantDatabase>, vehicleId: string): Promise<VehicleFuelDefaultsDto> {
    const vehicle = await db.selectFrom('vehicles').select(['id', 'odometer']).where('id', '=', vehicleId).executeTakeFirst();
    if (!vehicle) throw entityNotFound('VEHICLE', vehicleId);
    const driver = await currentDriver(db, vehicleId);
    const custody = driver?.employee_id ? await custodyOf(db, driver.employee_id) : undefined;
    return {
      vehicleId,
      odometer: Number(vehicle.odometer),
      driverEmployeeId: driver?.employee_id ?? null,
      driverName: driver?.driver_name ?? null,
      treasuryId: custody?.id ?? null,
      treasuryName: custody?.name ?? null,
    };
  }

  async create(db: Kysely<TenantDatabase>, input: CreateVehicleFuelLogDto, actor: FuelActor): Promise<VehicleFuelLogDto> {
    const id = randomUUID();
    await withTransaction(db, async (trx) => {
      const vehicle = await trx
        .selectFrom('vehicles')
        .select(['id', 'status', 'branch_id', 'plate_number', 'cost_center_id'])
        .where('id', '=', input.vehicleId)
        .executeTakeFirst();
      if (!vehicle) throw entityNotFound('VEHICLE', input.vehicleId);
      if (vehicle.status === 'retired') throw new BusinessRuleError('Retired vehicle.', { code: 'FLEET.VEHICLE_RETIRED', params: { plate: vehicle.plate_number } });
      await assertDocumentDate(trx, input.fuelDate, { future: true });

      // The driver: given, else the vehicle's current one.
      const current = await currentDriver(trx, vehicle.id);
      const driverEmployeeId = input.driverEmployeeId !== undefined ? input.driverEmployeeId : (current?.employee_id ?? null);
      let driverName = input.driverName ?? (driverEmployeeId && driverEmployeeId === current?.employee_id ? current.driver_name : null);
      if (driverEmployeeId && !driverName) {
        const employee = await trx.selectFrom('employees').select('full_name').where('id', '=', driverEmployeeId).executeTakeFirst();
        if (!employee) throw entityNotFound('EMPLOYEE', driverEmployeeId);
        driverName = employee.full_name;
      }
      if (!driverEmployeeId && !driverName && current) driverName = current.driver_name;

      if (actor.ownVehicleOnly) await this.assertOwnFill(trx, actor, current?.employee_id ?? null, input);

      const currency = await this.money.companyCurrency(trx);
      const amount = BigInt(input.amountMinorUnits);
      const category = await this.money.category(trx, 'fuel');
      let treasuryId: string | null = null;
      let supplierId: string | null = null;
      if (input.paymentMethod === 'treasury') {
        treasuryId = (await this.money.payFromTreasury(trx, input.treasuryId!, amount, currency, actor)).id;
      } else {
        supplierId = (await this.money.assertOnAccount(trx, input.supplierId!, actor)).id;
      }

      const number = await this.numbering.allocateNext(trx, NUMBERING, null);
      await trx
        .insertInto('vehicle_fuel_logs')
        .values({
          id,
          number: number.formatted,
          vehicle_id: vehicle.id,
          branch_id: vehicle.branch_id,
          fuel_date: input.fuelDate,
          liters: String(input.liters),
          amount_minor: amount.toString(),
          currency,
          odometer: input.odometer != null ? String(input.odometer) : null,
          station_name: input.stationName ?? null,
          driver_employee_id: driverEmployeeId,
          driver_name: driverName ?? null,
          payment_method: input.paymentMethod,
          treasury_id: treasuryId,
          supplier_id: supplierId,
          category_id: category.id,
          station_bill_id: null,
          notes: input.notes ?? null,
          created_by: actor.userId,
          void_date: null,
          void_reason: null,
          voided_by: null,
          voided_at: null,
        })
        .execute();
      if (input.odometer != null) {
        await this.vehicles.recordReading(
          trx,
          vehicle.id,
          { readingDate: input.fuelDate, reading: input.odometer, source: 'fuel', sourceId: id, notes: number.formatted },
          actor.userId,
        );
      }
      if (treasuryId) {
        await this.money.writePosted(trx, actor, id, {
          document: 'fuel_log',
          number: number.formatted,
          date: input.fuelDate,
          branchId: vehicle.branch_id,
          currency,
          description: [`تفويل ${number.formatted} — ${vehicle.plate_number}`, `${input.liters} لتر`, input.stationName].filter(Boolean).join(' — '),
          credit: { kind: 'treasury', treasuryId },
          lines: [
            {
              categoryId: category.id,
              categoryName: category.name,
              categoryAccountId: category.chart_of_account_id,
              costCenterId: vehicle.cost_center_id,
              amountMinorUnits: amount.toString(),
              description: null,
            },
          ],
        });
      }
    });
    return this.get(db, id);
  }

  async void(db: Kysely<TenantDatabase>, id: string, input: VoidFleetCostDto, actor: FleetActor): Promise<VehicleFuelLogDto> {
    await withTransaction(db, async (trx) => {
      await lockRowsForUpdate(trx, 'vehicle_fuel_logs', [id]);
      const row = await trx
        .selectFrom('vehicle_fuel_logs as f')
        .leftJoin('fleet_station_bills as b', 'b.id', 'f.station_bill_id')
        .select(['f.id', 'f.number', 'f.status', 'f.fuel_date', 'f.vehicle_id', 'f.treasury_id', 'f.station_bill_id', 'b.number as bill_number'])
        .where('f.id', '=', id)
        .executeTakeFirst();
      if (!row) throw entityNotFound('VEHICLE_FUEL_LOG', id);
      if (row.status === 'voided') throw new BusinessRuleError('Already voided.', { code: 'FLEET.FUEL_VOIDED', params: { number: row.number } });
      if (row.station_bill_id) {
        throw new BusinessRuleError('The fill-up is on a station bill.', { code: 'FLEET.FUEL_BILLED', params: { number: row.number, bill: row.bill_number ?? '' } });
      }
      const voidDate = voidDateFor(toIsoDay(row.fuel_date), input.date, localIsoDate());
      await assertDocumentDate(trx, voidDate, { future: true });
      if (row.treasury_id) await this.money.assertCanUndoTreasury(trx, row.treasury_id, actor);
      await trx
        .updateTable('vehicle_fuel_logs')
        .set({ status: 'voided', void_date: voidDate, void_reason: input.reason, voided_by: actor.userId, voided_at: new Date(), updated_at: new Date() })
        .where('id', '=', id)
        .execute();
      const removed = await trx.deleteFrom('vehicle_odometer_readings').where('source_id', '=', id).executeTakeFirst();
      if (Number(removed.numDeletedRows) > 0) await refreshVehicleOdometer(trx, row.vehicle_id);
      if (row.treasury_id) {
        await this.money.writeVoided(trx, actor, id, { document: 'fuel_log', number: row.number, voidDate, reason: input.reason });
      }
    });
    return this.get(db, id);
  }

  /** Consumption per vehicle over a period (the fill-ups' own km per litre, see fuel-economy.ts). */
  async summary(db: Kysely<TenantDatabase>, query: VehicleFuelSummaryQueryDto): Promise<VehicleFuelSummaryDto[]> {
    let q = db
      .selectFrom('vehicle_fuel_logs as f')
      .innerJoin('vehicles as v', 'v.id', 'f.vehicle_id')
      .select(['f.id', 'f.vehicle_id', 'v.plate_number', 'f.fuel_date', 'f.created_at', 'f.liters', 'f.amount_minor', 'f.odometer', 'f.currency'])
      .where('f.status', '=', 'posted');
    if (query.vehicleId) q = q.where('f.vehicle_id', '=', query.vehicleId);
    // The whole history up to `to`: the fill-up before `from` measures the first one inside the period.
    if (query.to) q = q.where('f.fuel_date', '<=', query.to);
    const rows = await q.execute();
    const byVehicle = new Map<string, typeof rows>();
    for (const row of rows) byVehicle.set(row.vehicle_id, [...(byVehicle.get(row.vehicle_id) ?? []), row]);
    const currency = await this.money.companyCurrency(db);
    const out: VehicleFuelSummaryDto[] = [];
    for (const [vehicleId, list] of byVehicle) {
      const fills = list.map(toFill);
      const economy = fillEconomy(fills);
      const inPeriod = fills.filter((f) => !query.from || f.date >= query.from);
      if (inPeriod.length === 0) continue;
      const totals = fuelTotals(inPeriod, economy);
      out.push({
        vehicleId,
        vehiclePlate: list[0]!.plate_number,
        fillUps: totals.fillUps,
        liters: totals.liters,
        amount: { amountMinorUnits: totals.amountMinor.toString(), currency },
        distanceKm: totals.distanceKm,
        kmPerLiter: totals.kmPerLiter,
        costPerKmMinorUnits: totals.costPerKmMinor !== null ? totals.costPerKmMinor.toString() : null,
      });
    }
    return out.sort((a, b) => a.vehiclePlate.localeCompare(b.vehiclePlate));
  }

  /** A driver (fleet.fuel.record only): his current vehicle, his own custody (or a station's account). */
  private async assertOwnFill(trx: Kysely<TenantDatabase>, actor: FuelActor, driverEmployeeId: string | null, input: CreateVehicleFuelLogDto): Promise<void> {
    const employee = actor.userId ? await trx.selectFrom('employees').select('id').where('user_id', '=', actor.userId).executeTakeFirst() : undefined;
    if (!employee || employee.id !== driverEmployeeId) {
      throw new BusinessRuleError('You can record fuel only for the vehicle you drive.', { code: 'FLEET.FUEL_NOT_YOUR_VEHICLE' });
    }
    if (input.driverEmployeeId && input.driverEmployeeId !== employee.id) {
      throw new BusinessRuleError('You can record fuel only for the vehicle you drive.', { code: 'FLEET.FUEL_NOT_YOUR_VEHICLE' });
    }
    if (input.paymentMethod === 'treasury') {
      const treasury = await trx.selectFrom('treasuries').select(['kind', 'employee_id']).where('id', '=', input.treasuryId!).executeTakeFirst();
      if (!treasury || treasury.kind !== 'custody' || treasury.employee_id !== employee.id) {
        throw new BusinessRuleError('Pay from your own custody.', { code: 'FLEET.FUEL_OWN_CUSTODY_ONLY' });
      }
    }
  }

  private async withEconomy(db: Kysely<TenantDatabase>, rows: FuelRow[]): Promise<VehicleFuelLogDto[]> {
    if (rows.length === 0) return [];
    const vehicleIds = [...new Set(rows.map((r) => r.vehicle_id))];
    const history = await db
      .selectFrom('vehicle_fuel_logs')
      .select(['id', 'vehicle_id', 'fuel_date', 'created_at', 'liters', 'amount_minor', 'odometer'])
      .where('vehicle_id', 'in', vehicleIds)
      .where('status', '=', 'posted')
      .execute();
    const economy = new Map<string, { distanceKm: number | null; kmPerLiter: number | null }>();
    for (const vehicleId of vehicleIds) {
      for (const [key, value] of fillEconomy(history.filter((h) => h.vehicle_id === vehicleId).map(toFill))) economy.set(key, value);
    }
    return rows.map((row) => toDto(row, economy.get(row.id) ?? { distanceKm: null, kmPerLiter: null }));
  }
}

export async function currentDriver(db: Kysely<TenantDatabase>, vehicleId: string) {
  return db.selectFrom('vehicle_drivers').select(['employee_id', 'driver_name']).where('vehicle_id', '=', vehicleId).where('to_date', 'is', null).executeTakeFirst();
}

async function custodyOf(db: Kysely<TenantDatabase>, employeeId: string) {
  return db
    .selectFrom('treasuries')
    .select(['id', 'name'])
    .where('kind', '=', 'custody')
    .where('employee_id', '=', employeeId)
    .where('is_active', '=', true)
    .orderBy('created_at', 'desc')
    .executeTakeFirst();
}

const UNBILLED = "d.payment_method = 'account' AND d.station_bill_id IS NULL AND d.status = 'posted'";

/** The fuel log in SQL (gap #59); `d` = vehicle_fuel_logs, with fuelQuery()'s joins and columns. */
const FUEL_LIST: DocumentListSpec = {
  from:
    'vehicle_fuel_logs d JOIN vehicles v ON v.id = d.vehicle_id LEFT JOIN treasuries t ON t.id = d.treasury_id ' +
    'LEFT JOIN suppliers s ON s.id = d.supplier_id LEFT JOIN fleet_station_bills b ON b.id = d.station_bill_id',
  extraColumns: 'v.plate_number, t.name AS treasury_name, s.name AS supplier_name, b.number AS bill_number',
  dateExpr: 'd.fuel_date',
  branchColumn: 'd.branch_id',
  partyColumn: 'd.supplier_id',
  searchColumns: ['d.number', 'v.plate_number', 'v.code', 'd.station_name', 's.name', 'd.driver_name'],
  orderBy: 'd.fuel_date DESC, d.created_at DESC, d.id DESC',
  money: { amount: "CASE WHEN d.status = 'posted' THEN d.amount_minor ELSE 0 END", currency: 'd.currency' },
  extraCounts: { unbilled: UNBILLED },
};

export function fuelQuery(db: Kysely<TenantDatabase>) {
  return db
    .selectFrom('vehicle_fuel_logs as f')
    .innerJoin('vehicles as v', 'v.id', 'f.vehicle_id')
    .leftJoin('treasuries as t', 't.id', 'f.treasury_id')
    .leftJoin('suppliers as s', 's.id', 'f.supplier_id')
    .leftJoin('fleet_station_bills as b', 'b.id', 'f.station_bill_id')
    .selectAll('f')
    .select(['v.plate_number', 't.name as treasury_name', 's.name as supplier_name', 'b.number as bill_number']);
}

export type FuelRow = Awaited<ReturnType<ReturnType<typeof fuelQuery>['executeTakeFirstOrThrow']>>;

function toFill(row: { id: string; fuel_date: string; created_at: Date; liters: string; amount_minor: string; odometer: string | null }): FuelFill {
  return {
    id: row.id,
    date: toIsoDay(row.fuel_date),
    sequence: new Date(row.created_at).toISOString(),
    liters: Number(row.liters),
    amountMinor: BigInt(row.amount_minor),
    odometer: row.odometer !== null ? Number(row.odometer) : null,
  };
}

export function toDto(row: FuelRow, economy: { distanceKm: number | null; kmPerLiter: number | null }): VehicleFuelLogDto {
  return {
    id: row.id,
    number: row.number,
    vehicleId: row.vehicle_id,
    vehiclePlate: row.plate_number,
    branchId: row.branch_id,
    fuelDate: toIsoDay(row.fuel_date),
    liters: Number(row.liters),
    amount: { amountMinorUnits: row.amount_minor, currency: row.currency },
    odometer: row.odometer !== null ? Number(row.odometer) : null,
    stationName: row.station_name,
    driverEmployeeId: row.driver_employee_id,
    driverName: row.driver_name,
    paymentMethod: row.payment_method as 'treasury' | 'account',
    treasuryId: row.treasury_id,
    treasuryName: row.treasury_name,
    supplierId: row.supplier_id,
    supplierName: row.supplier_name,
    stationBillId: row.station_bill_id,
    stationBillNumber: row.bill_number,
    status: row.status as 'posted' | 'voided',
    notes: row.notes,
    distanceKm: economy.distanceKm,
    kmPerLiter: economy.kmPerLiter,
    createdAt: row.created_at,
    voidDate: row.void_date ? toIsoDay(row.void_date) : null,
    voidReason: row.void_reason,
  };
}
