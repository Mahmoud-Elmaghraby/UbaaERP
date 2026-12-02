import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import type {
  AssignVehicleDriverDto,
  CreateVehicleDto,
  CreateVehicleOdometerReadingDto,
  FleetOptionsDto,
  UpdateVehicleDto,
  VehicleDriverDto,
  VehicleDto,
  VehicleFuelTypeDto,
  VehicleListQueryDto,
  VehicleOdometerQueryDto,
  VehicleOdometerReadingDto,
  VehicleOwnershipDto,
  VehicleStatusDto,
  VehicleTypeDto,
} from '@erp-platform/contracts';
import type { TenantDatabase } from '../../../database/tenant/kysely-client';
import { withTransaction } from '../../../database/tenant/transaction.util';
import { BusinessRuleError, isPostgresUniqueViolation } from '../../../shared/errors/domain-errors';
import { duplicateEntity, entityNotFound } from '../../../shared/errors/entity-errors';
import { localIsoDate } from '../../../shared/time/local-date';
import { pageDocuments, type DocumentListSpec, type DocumentPage } from '../../../shared/list-scope/paged-documents';
import type { ListScope } from '../../../shared/list-scope/list-scope';
import { NumberingSequencesService } from '../../settings/application/services/numbering-sequences.service';
import { odometerClash, previousDay } from '../domain/fleet-due';
import { FleetAlertsService } from './fleet-alerts.service';

const NUMBERING = 'vehicle';

/**
 * The vehicle file (migration 0160). A vehicle is created with its own cost centre (code = the vehicle's code),
 * which every later fleet cost carries. It may link the fixed asset it is (owned only) and the rep's van warehouse
 * it is (migration 0158) — each at most once. The driver is an employee (or just a name when HR isn't used) with
 * a history; the odometer is a log that never goes backwards, its highest reading kept on the vehicle.
 */
@Injectable()
export class VehiclesService {
  constructor(
    private readonly numbering: NumberingSequencesService,
    private readonly alerts: FleetAlertsService,
  ) {}

  async list(db: Kysely<TenantDatabase>, query: VehicleListQueryDto): Promise<VehicleDto[]> {
    let q = this.baseQuery(db);
    if (query.branchId) q = q.where('v.branch_id', '=', query.branchId);
    if (query.status) q = q.where('v.status', '=', query.status);
    else if (!query.includeRetired) q = q.where('v.status', '<>', 'retired');
    if (query.search) {
      const term = `%${query.search}%`;
      q = q.where((eb) =>
        eb.or([eb('v.plate_number', 'ilike', term), eb('v.code', 'ilike', term), eb('v.make', 'ilike', term), eb('v.model', 'ilike', term), eb('d.driver_name', 'ilike', term)]),
      );
    }
    const rows = await q.orderBy('v.code').execute();
    const counts = await this.alerts.countByVehicle(db, localIsoDate());
    return rows.map((row) => toDto(row, counts.get(row.id) ?? 0));
  }

  async getById(db: Kysely<TenantDatabase>, id: string): Promise<VehicleDto> {
    const row = await this.baseQuery(db).where('v.id', '=', id).executeTakeFirst();
    if (!row) throw entityNotFound('VEHICLE', id);
    const counts = await this.alerts.countByVehicle(db, localIsoDate(), id);
    return toDto(row, counts.get(id) ?? 0);
  }

  async create(db: Kysely<TenantDatabase>, input: CreateVehicleDto, actorUserId: string | null): Promise<VehicleDto> {
    const id = randomUUID();
    try {
      await withTransaction(db, async (trx) => {
        await this.assertLinks(trx, id, input.ownership ?? 'owned', input.fixedAssetId ?? null, input.warehouseId ?? null);
        const code = input.code ?? (await this.numbering.allocateNext(trx, NUMBERING, null)).formatted;
        const costCenterId = await this.createCostCenter(trx, code, input.plateNumber);
        const today = localIsoDate();
        const odometer = input.odometer ?? 0;
        await trx
          .insertInto('vehicles')
          .values({
            id,
            code,
            plate_number: input.plateNumber,
            vehicle_type: input.vehicleType ?? 'van',
            make: input.make ?? null,
            model: input.model ?? null,
            model_year: input.modelYear ?? null,
            color: input.color ?? null,
            chassis_number: input.chassisNumber ?? null,
            engine_number: input.engineNumber ?? null,
            fuel_type: input.fuelType ?? 'petrol',
            tank_capacity_liters: input.tankCapacityLiters != null ? String(input.tankCapacityLiters) : null,
            branch_id: input.branchId,
            status: input.status ?? 'active',
            ownership: input.ownership ?? 'owned',
            fixed_asset_id: input.fixedAssetId ?? null,
            warehouse_id: input.warehouseId ?? null,
            cost_center_id: costCenterId,
            acquisition_date: input.acquisitionDate ?? null,
            odometer: String(odometer),
            odometer_date: input.odometer !== undefined ? today : null,
            notes: input.notes ?? null,
            custom_fields: input.customFields ?? {},
            created_by: actorUserId,
          })
          .execute();
        if (input.odometer !== undefined) {
          await trx
            .insertInto('vehicle_odometer_readings')
            .values({ id: randomUUID(), vehicle_id: id, reading_date: today, reading: String(odometer), source: 'manual', notes: null, created_by: actorUserId })
            .execute();
        }
        if (input.driverEmployeeId || input.driverName) {
          const name = await this.driverName(trx, input.driverEmployeeId ?? null, input.driverName ?? null);
          await trx
            .insertInto('vehicle_drivers')
            .values({ id: randomUUID(), vehicle_id: id, employee_id: input.driverEmployeeId ?? null, driver_name: name, from_date: input.acquisitionDate ?? today, created_by: actorUserId })
            .execute();
        }
      });
    } catch (err) {
      throw uniqueToDuplicate(err, input.code, input.plateNumber);
    }
    return this.getById(db, id);
  }

  async update(db: Kysely<TenantDatabase>, id: string, input: UpdateVehicleDto): Promise<VehicleDto> {
    try {
      await withTransaction(db, async (trx) => {
        const existing = await trx.selectFrom('vehicles').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
        if (!existing) throw entityNotFound('VEHICLE', id);
        const ownership = (input.ownership ?? existing.ownership) as VehicleOwnershipDto;
        // A rented vehicle can't be a fixed asset: switching to rented drops the asset link unless one is given.
        const fixedAssetId = input.fixedAssetId !== undefined ? input.fixedAssetId : ownership === 'rented' ? null : existing.fixed_asset_id;
        const warehouseId = input.warehouseId !== undefined ? input.warehouseId : existing.warehouse_id;
        await this.assertLinks(trx, id, ownership, fixedAssetId, warehouseId);
        await trx
          .updateTable('vehicles')
          .set({
            ...(input.plateNumber !== undefined ? { plate_number: input.plateNumber } : {}),
            ...(input.vehicleType !== undefined ? { vehicle_type: input.vehicleType } : {}),
            ...(input.make !== undefined ? { make: input.make } : {}),
            ...(input.model !== undefined ? { model: input.model } : {}),
            ...(input.modelYear !== undefined ? { model_year: input.modelYear } : {}),
            ...(input.color !== undefined ? { color: input.color } : {}),
            ...(input.chassisNumber !== undefined ? { chassis_number: input.chassisNumber } : {}),
            ...(input.engineNumber !== undefined ? { engine_number: input.engineNumber } : {}),
            ...(input.fuelType !== undefined ? { fuel_type: input.fuelType } : {}),
            ...(input.tankCapacityLiters !== undefined ? { tank_capacity_liters: input.tankCapacityLiters != null ? String(input.tankCapacityLiters) : null } : {}),
            ...(input.branchId !== undefined ? { branch_id: input.branchId } : {}),
            ...(input.status !== undefined ? { status: input.status } : {}),
            ...(input.acquisitionDate !== undefined ? { acquisition_date: input.acquisitionDate } : {}),
            ...(input.notes !== undefined ? { notes: input.notes } : {}),
            ...(input.customFields !== undefined ? { custom_fields: input.customFields } : {}),
            ownership,
            fixed_asset_id: fixedAssetId,
            warehouse_id: warehouseId,
            updated_at: new Date(),
          })
          .where('id', '=', id)
          .execute();
        // The cost centre follows the plate in its name, so reports stay readable.
        if (input.plateNumber !== undefined && input.plateNumber !== existing.plate_number) {
          await trx.updateTable('cost_centers').set({ name: costCenterName(input.plateNumber), updated_at: new Date() }).where('id', '=', existing.cost_center_id).execute();
        }
      });
    } catch (err) {
      throw uniqueToDuplicate(err, undefined, input.plateNumber);
    }
    return this.getById(db, id);
  }

  /** What the vehicle form offers: possible drivers, free van warehouses, free fixed assets. */
  async options(db: Kysely<TenantDatabase>): Promise<FleetOptionsDto> {
    const [employees, vans, assets] = await Promise.all([
      db.selectFrom('employees').select(['id', 'code', 'full_name']).where('status', '=', 'active').orderBy('full_name').execute(),
      db
        .selectFrom('warehouses as w')
        .leftJoin('sales_reps as r', 'r.van_warehouse_id', 'w.id')
        .leftJoin('vehicles as v', 'v.warehouse_id', 'w.id')
        .select(['w.id', 'w.name', 'r.name as rep_name', 'v.id as vehicle_id'])
        .where('w.kind', '=', 'van')
        .where('w.is_active', '=', true)
        .orderBy('w.name')
        .execute(),
      db
        .selectFrom('fixed_assets as a')
        .leftJoin('vehicles as v', 'v.fixed_asset_id', 'a.id')
        .select(['a.id', 'a.code', 'a.name', 'v.id as vehicle_id'])
        .where('a.status', '<>', 'disposed')
        .orderBy('a.code')
        .execute(),
    ]);
    return {
      employees: employees.map((e) => ({ id: e.id, code: e.code, name: e.full_name })),
      vanWarehouses: vans.map((w) => ({ id: w.id, name: w.name, repName: w.rep_name, vehicleId: w.vehicle_id })),
      fixedAssets: assets.map((a) => ({ id: a.id, code: a.code, name: a.name, vehicleId: a.vehicle_id })),
    };
  }

  // ── drivers ────────────────────────────────────────────────────────────────

  async drivers(db: Kysely<TenantDatabase>, vehicleId: string): Promise<VehicleDriverDto[]> {
    await this.assertExists(db, vehicleId);
    const rows = await db.selectFrom('vehicle_drivers').selectAll().where('vehicle_id', '=', vehicleId).orderBy('from_date', 'desc').orderBy('created_at', 'desc').execute();
    return rows.map(driverToDto);
  }

  /**
   * A new driver from `fromDate`: the current assignment ends the day before (or on that day when it started
   * the same day). Neither an employee nor a name = just end the current assignment on `fromDate`.
   */
  async assignDriver(db: Kysely<TenantDatabase>, vehicleId: string, input: AssignVehicleDriverDto, actorUserId: string | null): Promise<VehicleDriverDto[]> {
    await withTransaction(db, async (trx) => {
      const vehicle = await trx.selectFrom('vehicles').select(['id']).where('id', '=', vehicleId).forUpdate().executeTakeFirst();
      if (!vehicle) throw entityNotFound('VEHICLE', vehicleId);
      const current = await trx.selectFrom('vehicle_drivers').selectAll().where('vehicle_id', '=', vehicleId).where('to_date', 'is', null).executeTakeFirst();
      const assigning = !!input.employeeId || !!input.driverName;
      if (current) {
        if (input.fromDate < current.from_date) {
          throw new BusinessRuleError('The new assignment starts before the current one.', {
            code: 'FLEET.DRIVER_BEFORE_CURRENT',
            params: { name: current.driver_name, date: current.from_date },
          });
        }
        if (assigning && current.employee_id && current.employee_id === input.employeeId) {
          throw new BusinessRuleError('This driver already has the vehicle.', { code: 'FLEET.DRIVER_ALREADY_ASSIGNED', params: { name: current.driver_name } });
        }
        const endDate = !assigning || input.fromDate === current.from_date ? input.fromDate : previousDay(input.fromDate);
        await trx.updateTable('vehicle_drivers').set({ to_date: endDate }).where('id', '=', current.id).execute();
      } else if (!assigning) {
        throw new BusinessRuleError('The vehicle has no driver to end.', { code: 'FLEET.NO_CURRENT_DRIVER' });
      }
      if (assigning) {
        const name = await this.driverName(trx, input.employeeId ?? null, input.driverName ?? null);
        await trx
          .insertInto('vehicle_drivers')
          .values({ id: randomUUID(), vehicle_id: vehicleId, employee_id: input.employeeId ?? null, driver_name: name, from_date: input.fromDate, notes: input.notes ?? null, created_by: actorUserId })
          .execute();
      }
    });
    return this.drivers(db, vehicleId);
  }

  // ── odometer ───────────────────────────────────────────────────────────────

  async odometerLog(db: Kysely<TenantDatabase>, vehicleId: string): Promise<VehicleOdometerReadingDto[]> {
    await this.assertExists(db, vehicleId);
    const rows = await db
      .selectFrom('vehicle_odometer_readings')
      .selectAll()
      .where('vehicle_id', '=', vehicleId)
      .orderBy('reading_date', 'desc')
      .orderBy('reading', 'desc')
      .execute();
    return rows.map(readingToDto);
  }

  /**
   * One page of a vehicle's odometer log (gap #59 — every fill-up and trip adds a reading, so it outgrows the old
   * 500-row cap within months): tab = the source (manual / service / fuel / trip), reading date, search in the notes.
   */
  async odometerPage(
    db: Kysely<TenantDatabase>,
    vehicleId: string,
    query: VehicleOdometerQueryDto,
    scope: ListScope,
    paging: { limit: number; offset: number },
  ): Promise<DocumentPage<VehicleOdometerReadingDto>> {
    await this.assertExists(db, vehicleId);
    const result = await pageDocuments<Parameters<typeof readingToDto>[0]>(
      db,
      ODOMETER_LIST,
      { status: query.status, fromDate: query.fromDate, toDate: query.toDate, q: query.q, narrow: [sql<boolean>`d.vehicle_id = ${vehicleId}::uuid`] },
      scope,
      paging,
    );
    return { ...result, rows: result.rows.map(readingToDto) };
  }

  async addReading(db: Kysely<TenantDatabase>, vehicleId: string, input: CreateVehicleOdometerReadingDto, actorUserId: string | null): Promise<VehicleOdometerReadingDto[]> {
    await withTransaction(db, (trx) =>
      this.recordReading(trx, vehicleId, { readingDate: input.readingDate, reading: input.reading, source: 'manual', sourceId: null, notes: input.notes ?? null }, actorUserId),
    );
    return this.odometerLog(db, vehicleId);
  }

  /** Only a hand-entered reading is deleted here; one from a maintenance record goes with that record. */
  async deleteReading(db: Kysely<TenantDatabase>, vehicleId: string, readingId: string): Promise<void> {
    await withTransaction(db, async (trx) => {
      await lockVehicle(trx, vehicleId);
      const row = await trx.selectFrom('vehicle_odometer_readings').select(['id', 'source']).where('id', '=', readingId).where('vehicle_id', '=', vehicleId).executeTakeFirst();
      if (!row) throw entityNotFound('VEHICLE_ODOMETER_READING', readingId);
      if (row.source !== 'manual') throw new BusinessRuleError('This reading belongs to a document.', { code: 'FLEET.ODOMETER_FROM_DOCUMENT' });
      await trx.deleteFrom('vehicle_odometer_readings').where('id', '=', readingId).execute();
      await refreshVehicleOdometer(trx, vehicleId);
    });
  }

  /** Adds a reading (manual or from a document) after checking it fits the log, and refreshes the vehicle. */
  async recordReading(
    trx: Kysely<TenantDatabase>,
    vehicleId: string,
    input: { readingDate: string; reading: number; source: 'manual' | 'service' | 'fuel' | 'trip'; sourceId: string | null; notes: string | null },
    actorUserId: string | null,
  ): Promise<void> {
    await lockVehicle(trx, vehicleId);
    const existing = await trx.selectFrom('vehicle_odometer_readings').select(['reading_date', 'reading']).where('vehicle_id', '=', vehicleId).execute();
    const clash = odometerClash(
      existing.map((r) => ({ readingDate: r.reading_date, reading: Number(r.reading) })),
      { readingDate: input.readingDate, reading: input.reading },
    );
    if (clash) {
      throw new BusinessRuleError('The odometer never goes backwards.', {
        code: 'FLEET.ODOMETER_BACKWARDS',
        params: { reading: clash.reading, date: clash.readingDate },
      });
    }
    await trx
      .insertInto('vehicle_odometer_readings')
      .values({
        id: randomUUID(),
        vehicle_id: vehicleId,
        reading_date: input.readingDate,
        reading: String(input.reading),
        source: input.source,
        source_id: input.sourceId,
        notes: input.notes,
        created_by: actorUserId,
      })
      .execute();
    await refreshVehicleOdometer(trx, vehicleId);
  }

  // ── helpers ────────────────────────────────────────────────────────────────

  async assertExists(db: Kysely<TenantDatabase>, id: string): Promise<{ id: string; status: string; branch_id: string; plate_number: string }> {
    const row = await db.selectFrom('vehicles').select(['id', 'status', 'branch_id', 'plate_number']).where('id', '=', id).executeTakeFirst();
    if (!row) throw entityNotFound('VEHICLE', id);
    return row;
  }

  private async driverName(trx: Kysely<TenantDatabase>, employeeId: string | null, name: string | null): Promise<string> {
    if (employeeId) {
      const employee = await trx.selectFrom('employees').select(['full_name']).where('id', '=', employeeId).executeTakeFirst();
      if (!employee) throw entityNotFound('EMPLOYEE', employeeId);
      return employee.full_name;
    }
    if (!name) throw new BusinessRuleError('A driver needs a name.', { code: 'FLEET.DRIVER_NAME_REQUIRED' });
    return name;
  }

  private async assertLinks(trx: Kysely<TenantDatabase>, vehicleId: string, ownership: VehicleOwnershipDto, fixedAssetId: string | null, warehouseId: string | null): Promise<void> {
    if (fixedAssetId) {
      if (ownership !== 'owned') throw new BusinessRuleError('Only an owned vehicle is a fixed asset.', { code: 'FLEET.ASSET_OWNED_ONLY' });
      const asset = await trx.selectFrom('fixed_assets').select(['id', 'name']).where('id', '=', fixedAssetId).executeTakeFirst();
      if (!asset) throw entityNotFound('FIXED_ASSET', fixedAssetId);
      const taken = await trx.selectFrom('vehicles').select(['plate_number']).where('fixed_asset_id', '=', fixedAssetId).where('id', '<>', vehicleId).executeTakeFirst();
      if (taken) throw new BusinessRuleError('The asset belongs to another vehicle.', { code: 'FLEET.ASSET_TAKEN', params: { name: asset.name, plate: taken.plate_number } });
    }
    if (warehouseId) {
      const warehouse = await trx.selectFrom('warehouses').select(['id', 'name', 'kind']).where('id', '=', warehouseId).executeTakeFirst();
      if (!warehouse) throw entityNotFound('WAREHOUSE', warehouseId);
      if (warehouse.kind !== 'van') throw new BusinessRuleError('Not a van warehouse.', { code: 'FLEET.WAREHOUSE_NOT_VAN', params: { name: warehouse.name } });
      const taken = await trx.selectFrom('vehicles').select(['plate_number']).where('warehouse_id', '=', warehouseId).where('id', '<>', vehicleId).executeTakeFirst();
      if (taken) throw new BusinessRuleError('The van belongs to another vehicle.', { code: 'FLEET.WAREHOUSE_TAKEN', params: { name: warehouse.name, plate: taken.plate_number } });
    }
  }

  /** The vehicle's own cost centre: its code, or the code with a suffix if a cost centre already uses it. */
  private async createCostCenter(trx: Kysely<TenantDatabase>, code: string, plate: string): Promise<string> {
    const id = randomUUID();
    const taken = await trx.selectFrom('cost_centers').select('id').where('code', '=', code).executeTakeFirst();
    const ccCode = taken ? `${code}-${id.slice(0, 4)}` : code;
    await trx.insertInto('cost_centers').values({ id, code: ccCode, name: costCenterName(plate), custom_fields: {} }).execute();
    return id;
  }

  private baseQuery(db: Kysely<TenantDatabase>) {
    return db
      .selectFrom('vehicles as v')
      .innerJoin('branches as b', 'b.id', 'v.branch_id')
      .innerJoin('cost_centers as cc', 'cc.id', 'v.cost_center_id')
      .leftJoin('fixed_assets as fa', 'fa.id', 'v.fixed_asset_id')
      .leftJoin('warehouses as w', 'w.id', 'v.warehouse_id')
      .leftJoin('sales_reps as r', 'r.van_warehouse_id', 'v.warehouse_id')
      .leftJoin('vehicle_drivers as d', (join) => join.onRef('d.vehicle_id', '=', 'v.id').on('d.to_date', 'is', null))
      .selectAll('v')
      .select([
        'b.name as branch_name',
        'cc.code as cost_center_code',
        sql<string | null>`fa.code || ' — ' || fa.name`.as('fixed_asset_name'),
        'w.name as warehouse_name',
        'r.name as van_rep_name',
        'd.employee_id as driver_employee_id',
        'd.driver_name',
        'd.from_date as driver_from',
      ]);
  }
}

async function lockVehicle(trx: Kysely<TenantDatabase>, vehicleId: string): Promise<void> {
  const row = await trx.selectFrom('vehicles').select('id').where('id', '=', vehicleId).forUpdate().executeTakeFirst();
  if (!row) throw entityNotFound('VEHICLE', vehicleId);
}

/** The vehicle keeps its highest reading and that reading's date. */
export async function refreshVehicleOdometer(trx: Kysely<TenantDatabase>, vehicleId: string): Promise<void> {
  const top = await trx
    .selectFrom('vehicle_odometer_readings')
    .select(['reading', 'reading_date'])
    .where('vehicle_id', '=', vehicleId)
    .orderBy('reading', 'desc')
    .orderBy('reading_date', 'desc')
    .limit(1)
    .executeTakeFirst();
  await trx
    .updateTable('vehicles')
    .set({ odometer: top?.reading ?? '0', odometer_date: top?.reading_date ?? null, updated_at: new Date() })
    .where('id', '=', vehicleId)
    .execute();
}

function costCenterName(plate: string): string {
  return `عربية ${plate}`;
}

function uniqueToDuplicate(err: unknown, code: string | undefined, plate: string | undefined): unknown {
  if (!isPostgresUniqueViolation(err)) return err;
  const constraint = (err as { constraint?: string }).constraint ?? '';
  if (constraint.includes('plate')) return duplicateEntity('VEHICLE', 'plate_number', plate);
  if (constraint.includes('code')) return duplicateEntity('VEHICLE', 'code', code);
  return err;
}

type VehicleRow = {
  id: string;
  code: string;
  plate_number: string;
  vehicle_type: string;
  make: string | null;
  model: string | null;
  model_year: number | null;
  color: string | null;
  chassis_number: string | null;
  engine_number: string | null;
  fuel_type: string;
  tank_capacity_liters: string | null;
  branch_id: string;
  branch_name: string;
  status: string;
  ownership: string;
  fixed_asset_id: string | null;
  fixed_asset_name: string | null;
  warehouse_id: string | null;
  warehouse_name: string | null;
  van_rep_name: string | null;
  cost_center_id: string;
  cost_center_code: string;
  acquisition_date: string | null;
  odometer: string;
  odometer_date: string | null;
  driver_employee_id: string | null;
  driver_name: string | null;
  driver_from: string | null;
  notes: string | null;
  custom_fields: Record<string, unknown>;
  created_at: Date;
  updated_at: Date;
};

function toDto(row: VehicleRow, alertCount: number): VehicleDto {
  return {
    id: row.id,
    code: row.code,
    plateNumber: row.plate_number,
    vehicleType: row.vehicle_type as VehicleTypeDto,
    make: row.make,
    model: row.model,
    modelYear: row.model_year,
    color: row.color,
    chassisNumber: row.chassis_number,
    engineNumber: row.engine_number,
    fuelType: row.fuel_type as VehicleFuelTypeDto,
    tankCapacityLiters: row.tank_capacity_liters !== null ? Number(row.tank_capacity_liters) : null,
    branchId: row.branch_id,
    branchName: row.branch_name,
    status: row.status as VehicleStatusDto,
    ownership: row.ownership as VehicleOwnershipDto,
    fixedAssetId: row.fixed_asset_id,
    fixedAssetName: row.fixed_asset_name,
    warehouseId: row.warehouse_id,
    warehouseName: row.warehouse_name,
    vanRepName: row.van_rep_name,
    costCenterId: row.cost_center_id,
    costCenterCode: row.cost_center_code,
    acquisitionDate: row.acquisition_date,
    odometer: Number(row.odometer),
    odometerDate: row.odometer_date,
    driver: row.driver_name && row.driver_from ? { employeeId: row.driver_employee_id, name: row.driver_name, fromDate: row.driver_from } : null,
    notes: row.notes,
    customFields: row.custom_fields ?? {},
    alertCount,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function driverToDto(row: { id: string; vehicle_id: string; employee_id: string | null; driver_name: string; from_date: string; to_date: string | null; notes: string | null }): VehicleDriverDto {
  return { id: row.id, vehicleId: row.vehicle_id, employeeId: row.employee_id, driverName: row.driver_name, fromDate: row.from_date, toDate: row.to_date, notes: row.notes };
}

/** A vehicle's odometer log in SQL (gap #59); `d` = vehicle_odometer_readings, the source as the tab. */
const ODOMETER_LIST: DocumentListSpec = {
  from: 'vehicle_odometer_readings d',
  dateExpr: 'd.reading_date',
  branchColumn: null,
  searchColumns: ['d.notes'],
  statusExpr: 'd.source',
  orderBy: 'd.reading_date DESC, d.reading DESC, d.id DESC',
};

function readingToDto(row: {
  id: string;
  vehicle_id: string;
  reading_date: string;
  reading: string;
  source: string;
  source_id: string | null;
  notes: string | null;
  created_at: Date;
}): VehicleOdometerReadingDto {
  return {
    id: row.id,
    vehicleId: row.vehicle_id,
    readingDate: row.reading_date,
    reading: Number(row.reading),
    source: row.source as VehicleOdometerReadingDto['source'],
    sourceId: row.source_id,
    notes: row.notes,
    createdAt: row.created_at,
  };
}
