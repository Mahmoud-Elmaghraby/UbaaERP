import { Injectable } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import type { VehicleCostKindDto, VehicleCostReportDto, VehicleCostReportQueryDto, VehicleCostRowDto } from '@erp-platform/contracts';
import type { TenantDatabase } from '../../../database/tenant/kysely-client';
import { BusinessRuleError } from '../../../shared/errors/domain-errors';
import { FeatureAvailabilityService } from '../../../shared/plans/feature-availability.service';
import { FEATURE_KEYS } from '../../../shared/plans/feature-catalog';
import { toIsoDay } from '../../../shared/time/document-date-guard';
import { FleetMoneyService } from './fleet-money.service';
import { costKindOf, kmInPeriod, perKm, type CostAccountKinds } from '../domain/vehicle-cost';

const KINDS: VehicleCostKindDto[] = ['fuel', 'maintenance', 'licence', 'rent', 'depreciation', 'other'];

/**
 * Cost per vehicle (light fleet part 3a, migration 0162 — owner's design: "cost per vehicle through a cost centre").
 * Read from the ledger: every posted line on a vehicle's own cost centre, on expense accounts, debit − credit (so a
 * void's mirror cancels its cost), grouped by kind — the fleet settings' fuel / maintenance / licence / rent items'
 * accounts, the fixed assets' depreciation expense accounts, and anything else posted on the vehicle's cost centre
 * (an expense voucher for parking, a purchase line…) as "other". Km come from the odometer log, litres from the fuel
 * log. Needs Accounting (the ledger) — a read only; Fleet never writes there.
 */
@Injectable()
export class VehicleCostReportService {
  constructor(
    private readonly money: FleetMoneyService,
    private readonly features: FeatureAvailabilityService,
  ) {}

  async report(db: Kysely<TenantDatabase>, schema: string, query: VehicleCostReportQueryDto): Promise<VehicleCostReportDto> {
    if (!(await this.features.isEnabled(db, schema, FEATURE_KEYS.ACCOUNTING))) {
      throw new BusinessRuleError('The cost report reads the ledger.', { code: 'FLEET.COST_REPORT_NEEDS_ACCOUNTING' });
    }
    let vq = db.selectFrom('vehicles').select(['id', 'code', 'plate_number', 'ownership', 'branch_id', 'cost_center_id']).orderBy('code');
    if (query.vehicleId) vq = vq.where('id', '=', query.vehicleId);
    if (query.branchId) vq = vq.where('branch_id', '=', query.branchId);
    const vehicles = await vq.execute();
    const currency = await this.money.companyCurrency(db);
    const kinds = await this.accountKinds(db);
    const empty = (): Record<VehicleCostKindDto, bigint> => Object.fromEntries(KINDS.map((k) => [k, 0n])) as Record<VehicleCostKindDto, bigint>;
    const totals = empty();
    if (vehicles.length === 0) return { from: query.from, to: query.to, currency, rows: [], totals: stringify(totals), totalMinorUnits: '0' };

    const centres = vehicles.map((v) => v.cost_center_id);
    const ledger = await db
      .selectFrom('journal_entry_lines as l')
      .innerJoin('journal_entries as e', 'e.id', 'l.journal_entry_id')
      .innerJoin('chart_of_accounts as a', 'a.id', 'l.account_id')
      .select([
        'l.cost_center_id',
        'a.id as account_id',
        'a.code as account_code',
        'a.name as account_name',
        sql<string>`SUM(l.debit_amount - l.credit_amount)`.as('net'),
      ])
      .where('e.status', '=', 'posted')
      .where('e.entry_date', '>=', query.from)
      .where('e.entry_date', '<=', query.to)
      .where('a.account_type', '=', 'expense')
      .where('l.cost_center_id', 'in', centres)
      .groupBy(['l.cost_center_id', 'a.id', 'a.code', 'a.name'])
      .execute();

    const vehicleIds = vehicles.map((v) => v.id);
    const readings = await db
      .selectFrom('vehicle_odometer_readings')
      .select(['vehicle_id', 'reading_date', 'reading'])
      .where('vehicle_id', 'in', vehicleIds)
      .where('reading_date', '<=', query.to)
      .execute();
    const fuel = await db
      .selectFrom('vehicle_fuel_logs')
      .select([
        'vehicle_id',
        sql<string>`SUM(liters)`.as('liters'),
        // On a station's account the cost posts with the station's bill; until then only the litres are known here.
        sql<string>`COALESCE(SUM(amount_minor) FILTER (WHERE payment_method = 'account' AND station_bill_id IS NULL), 0)`.as('unbilled'),
      ])
      .where('vehicle_id', 'in', vehicleIds)
      .where('status', '=', 'posted')
      .where('fuel_date', '>=', query.from)
      .where('fuel_date', '<=', query.to)
      .groupBy('vehicle_id')
      .execute();

    const rows: VehicleCostRowDto[] = vehicles.map((v) => {
      const costs = empty();
      const accounts: VehicleCostRowDto['accounts'] = [];
      for (const line of ledger.filter((l) => l.cost_center_id === v.cost_center_id)) {
        const amount = BigInt(line.net);
        if (amount === 0n) continue;
        const kind = costKindOf(line.account_id, kinds);
        costs[kind] += amount;
        totals[kind] += amount;
        accounts.push({ accountId: line.account_id, accountCode: line.account_code, accountName: line.account_name, kind, amountMinorUnits: amount.toString() });
      }
      accounts.sort((a, b) => a.accountCode.localeCompare(b.accountCode));
      const total = KINDS.reduce((sum, k) => sum + costs[k], 0n);
      const km = kmInPeriod(
        readings.filter((r) => r.vehicle_id === v.id).map((r) => ({ date: toIsoDay(r.reading_date), reading: Number(r.reading) })),
        query.from,
        query.to,
      );
      const fuelRow = fuel.find((f) => f.vehicle_id === v.id);
      const liters = Number(fuelRow?.liters ?? 0);
      return {
        vehicleId: v.id,
        vehicleCode: v.code,
        vehiclePlate: v.plate_number,
        ownership: v.ownership as 'owned' | 'rented',
        branchId: v.branch_id,
        costs: stringify(costs),
        totalMinorUnits: total.toString(),
        km,
        costPerKmMinorUnits: perKm(total, km),
        liters,
        litersPer100Km: km && km > 0 && liters > 0 ? Math.round((liters / km) * 100 * 100) / 100 : null,
        unbilledFuelMinorUnits: BigInt(fuelRow?.unbilled ?? 0).toString(),
        accounts,
      };
    });
    const grand = KINDS.reduce((sum, k) => sum + totals[k], 0n);
    return { from: query.from, to: query.to, currency, rows, totals: stringify(totals), totalMinorUnits: grand.toString() };
  }

  /** Which account means which kind of cost (fleet settings' items, fixed assets' depreciation accounts). */
  private async accountKinds(db: Kysely<TenantDatabase>): Promise<CostAccountKinds> {
    const s = await db
      .selectFrom('fleet_settings as s')
      .leftJoin('treasury_categories as f', 'f.id', 's.fuel_category_id')
      .leftJoin('treasury_categories as m', 'm.id', 's.maintenance_category_id')
      .leftJoin('treasury_categories as l', 'l.id', 's.licence_category_id')
      .leftJoin('treasury_categories as r', 'r.id', 's.rent_category_id')
      .select(['f.chart_of_account_id as fuel', 'm.chart_of_account_id as maintenance', 'l.chart_of_account_id as licence', 'r.chart_of_account_id as rent'])
      .where('s.id', '=', 1)
      .executeTakeFirst();
    const depreciation = await db.selectFrom('fixed_assets').select('expense_account_id').distinct().execute();
    return {
      fuel: s?.fuel ?? null,
      maintenance: s?.maintenance ?? null,
      licence: s?.licence ?? null,
      rent: s?.rent ?? null,
      depreciation: depreciation.map((d) => d.expense_account_id),
    };
  }
}

function stringify(values: Record<VehicleCostKindDto, bigint>): Record<VehicleCostKindDto, string> {
  return Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v.toString()])) as Record<VehicleCostKindDto, string>;
}
