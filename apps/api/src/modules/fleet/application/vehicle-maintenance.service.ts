import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { sql, type Kysely, type RawBuilder } from 'kysely';
import type {
  CreateVehicleServicePlanDto,
  CreateVehicleServiceRecordDto,
  CreateVehicleServiceTypeDto,
  UpdateVehicleServicePlanDto,
  UpdateVehicleServiceTypeDto,
  VehicleServicePlanDto,
  VehicleServiceRecordDto,
  VehicleServiceRecordQueryDto,
  VehicleServiceTypeDto,
  VoidVehicleServiceRecordDto,
} from '@erp-platform/contracts';
import type { TenantDatabase } from '../../../database/tenant/kysely-client';
import { withTransaction } from '../../../database/tenant/transaction.util';
import { BusinessRuleError, isPostgresUniqueViolation } from '../../../shared/errors/domain-errors';
import { duplicateEntity, entityNotFound } from '../../../shared/errors/entity-errors';
import { assertDocumentDate, toIsoDay } from '../../../shared/time/document-date-guard';
import { localIsoDate } from '../../../shared/time/local-date';
import { pageDocuments, type DocumentListSpec, type DocumentPage } from '../../../shared/list-scope/paged-documents';
import type { ListScope } from '../../../shared/list-scope/list-scope';
import { NumberingSequencesService } from '../../settings/application/services/numbering-sequences.service';
import { FleetAlertsService } from './fleet-alerts.service';
import { FleetMoneyService, voidDateFor, type FleetActor } from './fleet-money.service';
import { refreshVehicleOdometer, VehiclesService } from './vehicles.service';

const NUMBERING = 'vehicle_service';

/**
 * Maintenance (migration 0160): service types (oil change, tyres…) with default intervals, a plan per vehicle
 * and type (every X km and / or Y months, reminded before), and the maintenance log (MS-): what was done, by whom,
 * at what odometer and for how much. A record's odometer joins the odometer log. A record is corrected by voiding
 * it (its odometer reading goes with it).
 *
 * Paying (migration 0161): not through Ubaa ('none'), from a treasury (posted at once: Dr the maintenance item /
 * Cr the treasury) or on the account of the record's supplier (Dr the maintenance item / Cr payables naming the
 * supplier), always on the vehicle's cost centre, through the 'fleet.cost.posted' outbox event. Voiding a paid
 * record posts the mirror.
 */
@Injectable()
export class VehicleMaintenanceService {
  constructor(
    private readonly numbering: NumberingSequencesService,
    private readonly vehicles: VehiclesService,
    private readonly alerts: FleetAlertsService,
    private readonly money: FleetMoneyService,
  ) {}

  // ── service types ──────────────────────────────────────────────────────────

  async listTypes(db: Kysely<TenantDatabase>): Promise<VehicleServiceTypeDto[]> {
    const rows = await db.selectFrom('vehicle_service_types').selectAll().orderBy('is_active', 'desc').orderBy('name').execute();
    return rows.map(typeToDto);
  }

  async createType(db: Kysely<TenantDatabase>, input: CreateVehicleServiceTypeDto): Promise<VehicleServiceTypeDto> {
    const id = randomUUID();
    try {
      await db
        .insertInto('vehicle_service_types')
        .values({ id, name: input.name, interval_km: input.intervalKm ?? null, interval_months: input.intervalMonths ?? null })
        .execute();
    } catch (err) {
      if (isPostgresUniqueViolation(err)) throw duplicateEntity('VEHICLE_SERVICE_TYPE', 'name', input.name);
      throw err;
    }
    return this.getType(db, id);
  }

  async updateType(db: Kysely<TenantDatabase>, id: string, input: UpdateVehicleServiceTypeDto): Promise<VehicleServiceTypeDto> {
    await this.getType(db, id);
    try {
      await db
        .updateTable('vehicle_service_types')
        .set({
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.intervalKm !== undefined ? { interval_km: input.intervalKm } : {}),
          ...(input.intervalMonths !== undefined ? { interval_months: input.intervalMonths } : {}),
          ...(input.isActive !== undefined ? { is_active: input.isActive } : {}),
          updated_at: new Date(),
        })
        .where('id', '=', id)
        .execute();
    } catch (err) {
      if (isPostgresUniqueViolation(err)) throw duplicateEntity('VEHICLE_SERVICE_TYPE', 'name', input.name);
      throw err;
    }
    return this.getType(db, id);
  }

  async deleteType(db: Kysely<TenantDatabase>, id: string): Promise<void> {
    const type = await this.getType(db, id);
    const [plan, item] = await Promise.all([
      db.selectFrom('vehicle_service_plans').select('id').where('service_type_id', '=', id).limit(1).executeTakeFirst(),
      db.selectFrom('vehicle_service_items').select('id').where('service_type_id', '=', id).limit(1).executeTakeFirst(),
    ]);
    if (plan || item) throw new BusinessRuleError('The type is in use.', { code: 'FLEET.SERVICE_TYPE_IN_USE', params: { name: type.name } });
    await db.deleteFrom('vehicle_service_types').where('id', '=', id).execute();
  }

  private async getType(db: Kysely<TenantDatabase>, id: string): Promise<VehicleServiceTypeDto> {
    const row = await db.selectFrom('vehicle_service_types').selectAll().where('id', '=', id).executeTakeFirst();
    if (!row) throw entityNotFound('VEHICLE_SERVICE_TYPE', id);
    return typeToDto(row);
  }

  // ── plans ──────────────────────────────────────────────────────────────────

  listPlans(db: Kysely<TenantDatabase>, vehicleId?: string): Promise<VehicleServicePlanDto[]> {
    return this.alerts.plans(db, { vehicleId });
  }

  async createPlan(db: Kysely<TenantDatabase>, vehicleId: string, input: CreateVehicleServicePlanDto): Promise<VehicleServicePlanDto> {
    await this.vehicles.assertExists(db, vehicleId);
    const type = await db.selectFrom('vehicle_service_types').selectAll().where('id', '=', input.serviceTypeId).executeTakeFirst();
    if (!type) throw entityNotFound('VEHICLE_SERVICE_TYPE', input.serviceTypeId);
    const intervalKm = input.intervalKm !== undefined ? input.intervalKm : type.interval_km;
    const intervalMonths = input.intervalMonths !== undefined ? input.intervalMonths : type.interval_months;
    assertInterval(intervalKm, intervalMonths);
    const id = randomUUID();
    try {
      await db
        .insertInto('vehicle_service_plans')
        .values({
          id,
          vehicle_id: vehicleId,
          service_type_id: type.id,
          interval_km: intervalKm,
          interval_months: intervalMonths,
          ...(input.remindKm !== undefined ? { remind_km: input.remindKm } : {}),
          ...(input.remindDays !== undefined ? { remind_days: input.remindDays } : {}),
          baseline_date: input.baselineDate ?? null,
          baseline_odometer: input.baselineOdometer != null ? String(input.baselineOdometer) : null,
        })
        .execute();
    } catch (err) {
      if (isPostgresUniqueViolation(err)) throw duplicateEntity('VEHICLE_SERVICE_PLAN', 'service_type', type.name);
      throw err;
    }
    return this.getPlan(db, id);
  }

  async updatePlan(db: Kysely<TenantDatabase>, id: string, input: UpdateVehicleServicePlanDto): Promise<VehicleServicePlanDto> {
    const existing = await db.selectFrom('vehicle_service_plans').selectAll().where('id', '=', id).executeTakeFirst();
    if (!existing) throw entityNotFound('VEHICLE_SERVICE_PLAN', id);
    assertInterval(input.intervalKm !== undefined ? input.intervalKm : existing.interval_km, input.intervalMonths !== undefined ? input.intervalMonths : existing.interval_months);
    await db
      .updateTable('vehicle_service_plans')
      .set({
        ...(input.intervalKm !== undefined ? { interval_km: input.intervalKm } : {}),
        ...(input.intervalMonths !== undefined ? { interval_months: input.intervalMonths } : {}),
        ...(input.remindKm !== undefined ? { remind_km: input.remindKm } : {}),
        ...(input.remindDays !== undefined ? { remind_days: input.remindDays } : {}),
        ...(input.baselineDate !== undefined ? { baseline_date: input.baselineDate } : {}),
        ...(input.baselineOdometer !== undefined ? { baseline_odometer: input.baselineOdometer != null ? String(input.baselineOdometer) : null } : {}),
        ...(input.isActive !== undefined ? { is_active: input.isActive } : {}),
        updated_at: new Date(),
      })
      .where('id', '=', id)
      .execute();
    return this.getPlan(db, id);
  }

  async deletePlan(db: Kysely<TenantDatabase>, id: string): Promise<void> {
    const result = await db.deleteFrom('vehicle_service_plans').where('id', '=', id).executeTakeFirst();
    if (Number(result.numDeletedRows) === 0) throw entityNotFound('VEHICLE_SERVICE_PLAN', id);
  }

  private async getPlan(db: Kysely<TenantDatabase>, id: string): Promise<VehicleServicePlanDto> {
    const [plan] = await this.alerts.plans(db, { planId: id });
    if (!plan) throw entityNotFound('VEHICLE_SERVICE_PLAN', id);
    return plan;
  }

  // ── maintenance records (MS-) ──────────────────────────────────────────────

  async listRecords(db: Kysely<TenantDatabase>, query: VehicleServiceRecordQueryDto): Promise<VehicleServiceRecordDto[]> {
    let q = recordQuery(db);
    if (query.vehicleId) q = q.where('s.vehicle_id', '=', query.vehicleId);
    if (query.from) q = q.where('s.service_date', '>=', query.from);
    if (query.to) q = q.where('s.service_date', '<=', query.to);
    if (!query.includeVoided) q = q.where('s.status', '=', 'done');
    const rows = await q.orderBy('s.service_date', 'desc').orderBy('s.created_at', 'desc').execute();
    return this.withItems(db, rows);
  }

  /**
   * One page of the maintenance log (gap #59): tab = done / voided, vehicle, supplier, service date, branch (the
   * user's branches in SQL), search; totals of the records' cost (a voided record counts 0).
   */
  async pageRecords(
    db: Kysely<TenantDatabase>,
    query: VehicleServiceRecordQueryDto,
    scope: ListScope,
    paging: { limit: number; offset: number },
  ): Promise<DocumentPage<VehicleServiceRecordDto>> {
    const narrow: RawBuilder<boolean>[] = [];
    if (query.vehicleId) narrow.push(sql<boolean>`d.vehicle_id = ${query.vehicleId}::uuid`);
    const result = await pageDocuments<RecordRow>(
      db,
      RECORD_LIST,
      {
        status: query.status,
        partyId: query.supplierId,
        fromDate: query.fromDate ?? query.from,
        toDate: query.toDate ?? query.to,
        branchId: query.branchId,
        q: query.q,
        narrow,
      },
      scope,
      paging,
    );
    return { ...result, rows: await this.withItems(db, result.rows) };
  }

  async getRecord(db: Kysely<TenantDatabase>, id: string): Promise<VehicleServiceRecordDto> {
    const row = await recordQuery(db).where('s.id', '=', id).executeTakeFirst();
    if (!row) throw entityNotFound('VEHICLE_SERVICE', id);
    const [dto] = await this.withItems(db, [row]);
    return dto!;
  }

  async createRecord(db: Kysely<TenantDatabase>, input: CreateVehicleServiceRecordDto, actor: FleetActor): Promise<VehicleServiceRecordDto> {
    const actorUserId = actor.userId;
    const paymentMethod = input.paymentMethod ?? 'none';
    const id = randomUUID();
    await withTransaction(db, async (trx) => {
      const vehicle = await this.vehicles.assertExists(trx, input.vehicleId);
      if (vehicle.status === 'retired') throw new BusinessRuleError('Retired vehicle.', { code: 'FLEET.VEHICLE_RETIRED', params: { plate: vehicle.plate_number } });
      if (input.supplierId) {
        const supplier = await trx.selectFrom('suppliers').select('id').where('id', '=', input.supplierId).executeTakeFirst();
        if (!supplier) throw entityNotFound('SUPPLIER', input.supplierId);
      }
      const typeIds = [...new Set(input.items.map((i) => i.serviceTypeId).filter((t): t is string => !!t))];
      if (typeIds.length > 0) {
        const found = await trx.selectFrom('vehicle_service_types').select('id').where('id', 'in', typeIds).execute();
        const missing = typeIds.find((t) => !found.some((f) => f.id === t));
        if (missing) throw entityNotFound('VEHICLE_SERVICE_TYPE', missing);
      }
      const currency = await this.money.companyCurrency(trx);
      const total = input.items.reduce((sum, i) => sum + BigInt(i.amountMinorUnits), 0n);

      // Paying: a treasury now, or the supplier's account; either needs an amount.
      let treasuryId: string | null = null;
      let category: Awaited<ReturnType<FleetMoneyService['category']>> | null = null;
      if (paymentMethod !== 'none') {
        if (total <= 0n) throw new BusinessRuleError('A paid record needs an amount.', { code: 'FLEET.PAYMENT_NEEDS_AMOUNT' });
        await assertDocumentDate(trx, input.serviceDate, { future: true });
        category = await this.money.category(trx, 'maintenance');
        if (paymentMethod === 'treasury') {
          if (!input.treasuryId) throw new BusinessRuleError('Choose the treasury that paid.', { code: 'FLEET.PAYMENT_TREASURY_REQUIRED' });
          treasuryId = (await this.money.payFromTreasury(trx, input.treasuryId, total, currency, actor)).id;
        } else {
          if (!input.supplierId) throw new BusinessRuleError('Choose the supplier to pay on account.', { code: 'FLEET.PAYMENT_SUPPLIER_REQUIRED' });
          await this.money.assertOnAccount(trx, input.supplierId, actor);
        }
      }
      const number = await this.numbering.allocateNext(trx, NUMBERING, null);
      await trx
        .insertInto('vehicle_services')
        .values({
          id,
          number: number.formatted,
          vehicle_id: vehicle.id,
          branch_id: vehicle.branch_id,
          service_date: input.serviceDate,
          odometer: input.odometer != null ? String(input.odometer) : null,
          vendor_name: input.vendorName ?? null,
          supplier_id: input.supplierId ?? null,
          currency,
          total_minor: total.toString(),
          notes: input.notes ?? null,
          created_by: actorUserId,
          payment_method: paymentMethod,
          treasury_id: treasuryId,
          category_id: category?.id ?? null,
        })
        .execute();
      await trx
        .insertInto('vehicle_service_items')
        .values(
          input.items.map((item) => ({
            id: randomUUID(),
            service_id: id,
            service_type_id: item.serviceTypeId ?? null,
            description: item.description ?? null,
            amount_minor: item.amountMinorUnits,
          })),
        )
        .execute();
      if (input.odometer != null) {
        await this.vehicles.recordReading(
          trx,
          vehicle.id,
          { readingDate: input.serviceDate, reading: input.odometer, source: 'service', sourceId: id, notes: number.formatted },
          actorUserId,
        );
      }
      if (paymentMethod !== 'none' && category) {
        const full = await trx.selectFrom('vehicles').select('cost_center_id').where('id', '=', vehicle.id).executeTakeFirstOrThrow();
        await this.money.writePosted(trx, actor, id, {
          document: 'service',
          number: number.formatted,
          date: input.serviceDate,
          branchId: vehicle.branch_id,
          currency,
          description: [`صيانة ${number.formatted} — ${vehicle.plate_number}`, input.vendorName].filter(Boolean).join(' — '),
          credit: paymentMethod === 'treasury' ? { kind: 'treasury', treasuryId: treasuryId! } : { kind: 'supplier', supplierId: input.supplierId! },
          lines: [
            {
              categoryId: category.id,
              categoryName: category.name,
              categoryAccountId: category.chart_of_account_id,
              costCenterId: full.cost_center_id,
              amountMinorUnits: total.toString(),
              description: null,
            },
          ],
        });
      }
    });
    return this.getRecord(db, id);
  }

  async voidRecord(db: Kysely<TenantDatabase>, id: string, input: VoidVehicleServiceRecordDto, actor: FleetActor): Promise<VehicleServiceRecordDto> {
    await withTransaction(db, async (trx) => {
      const row = await trx
        .selectFrom('vehicle_services')
        .select(['id', 'number', 'status', 'vehicle_id', 'service_date', 'payment_method', 'treasury_id'])
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst();
      if (!row) throw entityNotFound('VEHICLE_SERVICE', id);
      if (row.status === 'voided') throw new BusinessRuleError('Already voided.', { code: 'FLEET.SERVICE_VOIDED', params: { number: row.number } });
      const paid = row.payment_method !== 'none';
      let voidDate: string | null = null;
      if (paid) {
        voidDate = voidDateFor(toIsoDay(row.service_date), input.date, localIsoDate());
        await assertDocumentDate(trx, voidDate, { future: true });
        if (row.treasury_id) await this.money.assertCanUndoTreasury(trx, row.treasury_id, actor);
      }
      await trx
        .updateTable('vehicle_services')
        .set({ status: 'voided', void_reason: input.reason, voided_by: actor.userId, voided_at: new Date(), void_date: voidDate, updated_at: new Date() })
        .where('id', '=', id)
        .execute();
      const removed = await trx.deleteFrom('vehicle_odometer_readings').where('source_id', '=', id).executeTakeFirst();
      if (Number(removed.numDeletedRows) > 0) await refreshVehicleOdometer(trx, row.vehicle_id);
      if (paid && voidDate) await this.money.writeVoided(trx, actor, id, { document: 'service', number: row.number, voidDate, reason: input.reason });
    });
    return this.getRecord(db, id);
  }

  private async withItems(db: Kysely<TenantDatabase>, rows: RecordRow[]): Promise<VehicleServiceRecordDto[]> {
    if (rows.length === 0) return [];
    const items = await db
      .selectFrom('vehicle_service_items as i')
      .leftJoin('vehicle_service_types as t', 't.id', 'i.service_type_id')
      .select(['i.id', 'i.service_id', 'i.service_type_id', 'i.description', 'i.amount_minor', 't.name as type_name'])
      .where(
        'i.service_id',
        'in',
        rows.map((r) => r.id),
      )
      .execute();
    return rows.map((row) => ({
      id: row.id,
      number: row.number,
      vehicleId: row.vehicle_id,
      vehiclePlate: row.plate_number,
      branchId: row.branch_id,
      serviceDate: row.service_date,
      odometer: row.odometer !== null ? Number(row.odometer) : null,
      vendorName: row.vendor_name,
      supplierId: row.supplier_id,
      supplierName: row.supplier_name,
      total: { amountMinorUnits: row.total_minor, currency: row.currency },
      status: row.status as 'done' | 'voided',
      notes: row.notes,
      items: items
        .filter((i) => i.service_id === row.id)
        .map((i) => ({
          id: i.id,
          serviceTypeId: i.service_type_id,
          serviceTypeName: i.type_name,
          description: i.description,
          amount: { amountMinorUnits: i.amount_minor, currency: row.currency },
        })),
      createdAt: row.created_at,
      voidReason: row.void_reason,
      voidedAt: row.voided_at,
      paymentMethod: row.payment_method as 'none' | 'treasury' | 'supplier',
      treasuryId: row.treasury_id,
      treasuryName: row.treasury_name,
      voidDate: row.void_date ? toIsoDay(row.void_date) : null,
    }));
  }
}

function recordQuery(db: Kysely<TenantDatabase>) {
  return db
    .selectFrom('vehicle_services as s')
    .innerJoin('vehicles as v', 'v.id', 's.vehicle_id')
    .leftJoin('suppliers as sp', 'sp.id', 's.supplier_id')
    .leftJoin('treasuries as t', 't.id', 's.treasury_id')
    .selectAll('s')
    .select(['v.plate_number', 'sp.name as supplier_name', 't.name as treasury_name']);
}

/** The maintenance log in SQL (gap #59); `d` = vehicle_services, with recordQuery()'s joins and columns. */
const RECORD_LIST: DocumentListSpec = {
  from:
    'vehicle_services d JOIN vehicles v ON v.id = d.vehicle_id LEFT JOIN suppliers sp ON sp.id = d.supplier_id ' +
    'LEFT JOIN treasuries t ON t.id = d.treasury_id',
  extraColumns: 'v.plate_number, sp.name AS supplier_name, t.name AS treasury_name',
  dateExpr: 'd.service_date',
  branchColumn: 'd.branch_id',
  partyColumn: 'd.supplier_id',
  searchColumns: ['d.number', 'v.plate_number', 'v.code', 'd.vendor_name', 'sp.name', 'd.notes'],
  orderBy: 'd.service_date DESC, d.created_at DESC, d.id DESC',
  money: { amount: "CASE WHEN d.status = 'done' THEN d.total_minor ELSE 0 END", currency: 'd.currency' },
};

type RecordRow = {
  id: string;
  number: string;
  vehicle_id: string;
  plate_number: string;
  branch_id: string | null;
  service_date: string;
  odometer: string | null;
  vendor_name: string | null;
  supplier_id: string | null;
  supplier_name: string | null;
  currency: string;
  total_minor: string;
  status: string;
  notes: string | null;
  created_at: Date;
  void_reason: string | null;
  voided_at: Date | null;
  payment_method: string;
  treasury_id: string | null;
  treasury_name: string | null;
  void_date: string | null;
};

function assertInterval(km: number | null, months: number | null): void {
  if (km === null && months === null) {
    throw new BusinessRuleError('A plan needs km or months.', { code: 'FLEET.PLAN_INTERVAL_REQUIRED' });
  }
}

function typeToDto(row: { id: string; name: string; interval_km: number | null; interval_months: number | null; is_active: boolean }): VehicleServiceTypeDto {
  return { id: row.id, name: row.name, intervalKm: row.interval_km, intervalMonths: row.interval_months, isActive: row.is_active };
}
