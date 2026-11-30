import { Injectable } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import type { FleetAlertDto, VehicleDocumentKindDto, VehicleServicePlanDto } from '@erp-platform/contracts';
import type { TenantDatabase } from '../../../database/tenant/kysely-client';
import { localIsoDate } from '../../../shared/time/local-date';
import { documentStatus, servicePlanDue } from '../domain/fleet-due';

const DOCUMENT_TITLES: Record<VehicleDocumentKindDto, string> = {
  traffic_licence: 'رخصة تسيير',
  insurance: 'تأمين',
  inspection: 'فحص فني',
  driver_licence: 'رخصة قيادة',
  other: 'وثيقة',
};

/**
 * The fleet's alerts (migration 0160), computed live — there is no notification store: expired / due-soon
 * renewals (current rows only) and overdue / due-soon maintenance plans of vehicles still in service. Also
 * computes every plan's next due point, which the maintenance screens show.
 */
@Injectable()
export class FleetAlertsService {
  async alerts(db: Kysely<TenantDatabase>, today = localIsoDate(), vehicleId?: string): Promise<FleetAlertDto[]> {
    const out: FleetAlertDto[] = [];

    let docs = db
      .selectFrom('vehicle_documents as d')
      .leftJoin('vehicles as v', 'v.id', 'd.vehicle_id')
      .leftJoin('employees as e', 'e.id', 'd.employee_id')
      .select(['d.id', 'd.vehicle_id', 'd.kind', 'd.title', 'd.expiry_date', 'd.remind_days', 'd.holder_name', 'v.plate_number', 'v.status as vehicle_status', 'e.full_name'])
      .where('d.renewed_by_id', 'is', null)
      // Only rows inside their remind window can be alerts: expiry − remind_days ≤ today.
      .where(sql<boolean>`d.expiry_date - d.remind_days <= ${today}::date`);
    if (vehicleId) docs = docs.where('d.vehicle_id', '=', vehicleId);
    for (const d of await docs.execute()) {
      if (d.vehicle_status === 'retired') continue;
      const { status, daysLeft } = documentStatus({ expiryDate: d.expiry_date, remindDays: d.remind_days, renewed: false, today });
      if (status !== 'expired' && status !== 'due_soon') continue;
      const kind = d.kind as VehicleDocumentKindDto;
      out.push({
        kind: status === 'expired' ? 'document_expired' : 'document_due',
        vehicleId: d.vehicle_id,
        vehiclePlate: d.plate_number,
        refId: d.id,
        documentKind: kind,
        title: d.title ?? DOCUMENT_TITLES[kind],
        holderName: d.full_name ?? d.holder_name,
        dueDate: d.expiry_date,
        dueOdometer: null,
        daysLeft,
        kmLeft: null,
      });
    }

    for (const plan of await this.plans(db, { vehicleId, activeOnly: true, today })) {
      if (plan.dueStatus !== 'overdue' && plan.dueStatus !== 'due_soon') continue;
      out.push({
        kind: plan.dueStatus === 'overdue' ? 'service_overdue' : 'service_due',
        vehicleId: plan.vehicleId,
        vehiclePlate: plan.vehiclePlate,
        refId: plan.id,
        documentKind: null,
        title: plan.serviceTypeName,
        holderName: null,
        dueDate: plan.nextDueDate,
        dueOdometer: plan.nextDueOdometer,
        daysLeft: plan.daysLeft,
        kmLeft: plan.kmLeft,
      });
    }
    // Overdue / expired first, then by how close they are.
    const rank = (a: FleetAlertDto) => (a.kind === 'document_expired' || a.kind === 'service_overdue' ? 0 : 1);
    return out.sort((a, b) => rank(a) - rank(b) || (a.daysLeft ?? 9999) - (b.daysLeft ?? 9999));
  }

  async countByVehicle(db: Kysely<TenantDatabase>, today: string, vehicleId?: string): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    for (const alert of await this.alerts(db, today, vehicleId)) {
      if (alert.vehicleId) counts.set(alert.vehicleId, (counts.get(alert.vehicleId) ?? 0) + 1);
    }
    return counts;
  }

  /**
   * Maintenance plans with their next due point. "Last done" is the latest maintenance record (not voided) of
   * the vehicle that included the plan's type, unless the plan's baseline is later.
   */
  async plans(
    db: Kysely<TenantDatabase>,
    filter: { vehicleId?: string; planId?: string; activeOnly?: boolean; today?: string },
  ): Promise<VehicleServicePlanDto[]> {
    const today = filter.today ?? localIsoDate();
    let q = db
      .selectFrom('vehicle_service_plans as p')
      .innerJoin('vehicles as v', 'v.id', 'p.vehicle_id')
      .innerJoin('vehicle_service_types as t', 't.id', 'p.service_type_id')
      .selectAll('p')
      .select(['v.plate_number', 'v.odometer as vehicle_odometer', 'v.status as vehicle_status', 't.name as type_name']);
    if (filter.vehicleId) q = q.where('p.vehicle_id', '=', filter.vehicleId);
    if (filter.planId) q = q.where('p.id', '=', filter.planId);
    if (filter.activeOnly) q = q.where('p.is_active', '=', true).where('v.status', '<>', 'retired');
    const plans = await q.orderBy('v.plate_number').orderBy('t.name').execute();
    if (plans.length === 0) return [];

    const vehicleIds = [...new Set(plans.map((p) => p.vehicle_id))];
    const lastDone = await db
      .selectFrom('vehicle_service_items as i')
      .innerJoin('vehicle_services as s', 's.id', 'i.service_id')
      .select(['s.vehicle_id', 'i.service_type_id', 's.service_date', 's.odometer', 's.number'])
      .distinctOn(['s.vehicle_id', 'i.service_type_id'])
      .where('s.status', '=', 'done')
      .where('s.vehicle_id', 'in', vehicleIds)
      .where('i.service_type_id', 'is not', null)
      .orderBy('s.vehicle_id')
      .orderBy('i.service_type_id')
      .orderBy('s.service_date', 'desc')
      .orderBy(sql`s.odometer DESC NULLS LAST`)
      .execute();
    const lastByKey = new Map(lastDone.map((r) => [`${r.vehicle_id}:${r.service_type_id}`, r]));

    return plans.map((p) => {
      const record = lastByKey.get(`${p.vehicle_id}:${p.service_type_id}`);
      const useRecord = !!record && (!p.baseline_date || record.service_date >= p.baseline_date);
      const lastDate = useRecord ? record!.service_date : p.baseline_date;
      const lastOdometer = useRecord ? (record!.odometer !== null ? Number(record!.odometer) : null) : p.baseline_odometer !== null ? Number(p.baseline_odometer) : null;
      const due = servicePlanDue({
        intervalKm: p.interval_km,
        intervalMonths: p.interval_months,
        remindKm: p.remind_km,
        remindDays: p.remind_days,
        lastDate,
        lastOdometer,
        currentOdometer: Number(p.vehicle_odometer),
        today,
      });
      return {
        id: p.id,
        vehicleId: p.vehicle_id,
        vehiclePlate: p.plate_number,
        serviceTypeId: p.service_type_id,
        serviceTypeName: p.type_name,
        intervalKm: p.interval_km,
        intervalMonths: p.interval_months,
        remindKm: p.remind_km,
        remindDays: p.remind_days,
        baselineDate: p.baseline_date,
        baselineOdometer: p.baseline_odometer !== null ? Number(p.baseline_odometer) : null,
        isActive: p.is_active,
        lastDate,
        lastOdometer,
        lastServiceNumber: useRecord ? record!.number : null,
        nextDueDate: due.nextDueDate,
        nextDueOdometer: due.nextDueOdometer,
        daysLeft: due.daysLeft,
        kmLeft: due.kmLeft,
        dueStatus: p.is_active ? due.status : 'unknown',
      };
    });
  }
}
