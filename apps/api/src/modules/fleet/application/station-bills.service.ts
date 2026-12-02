import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { Kysely } from 'kysely';
import type { CreateFleetStationBillDto, FleetStationBillDto, FleetStationBillQueryDto, VoidFleetCostDto } from '@erp-platform/contracts';
import type { TenantDatabase } from '../../../database/tenant/kysely-client';
import { withTransaction } from '../../../database/tenant/transaction.util';
import { BusinessRuleError } from '../../../shared/errors/domain-errors';
import { entityNotFound } from '../../../shared/errors/entity-errors';
import { assertDocumentDate, toIsoDay } from '../../../shared/time/document-date-guard';
import { localIsoDate } from '../../../shared/time/local-date';
import { lockRowsForUpdate } from '../../../shared/persistence/row-locks';
import { pageDocuments, type DocumentListSpec, type DocumentPage } from '../../../shared/list-scope/paged-documents';
import type { ListScope } from '../../../shared/list-scope/list-scope';
import type { FleetCostLine } from '../../../shared/events/fleet-cost-event';
import { NumberingSequencesService } from '../../settings/application/services/numbering-sequences.service';
import { FleetMoneyService, voidDateFor, type FleetActor } from './fleet-money.service';
import { VehicleFuelService } from './vehicle-fuel.service';

const NUMBERING = 'fleet_station_bill';

/**
 * The station's bill (SB-, migration 0161 — «كارت المحطة», owner's pick for delivery 1). Fill-ups on account at
 * a station post nothing; once a month the station's invoice is matched against them: the bill takes the
 * selected unbilled fill-ups of that station inside the period, carries the station's own invoice number, and —
 * when the station's printed total is given — must equal them to the piastre. Posting writes 'fleet.cost.posted':
 * Dr the fuel item per vehicle cost centre / Cr accounts payable naming the station, so the station's statement,
 * balance and payments work as for any supplier (no change to Purchases). Voiding mirrors the entry and frees
 * the fill-ups for a corrected bill.
 */
@Injectable()
export class StationBillsService {
  constructor(
    private readonly numbering: NumberingSequencesService,
    private readonly money: FleetMoneyService,
    private readonly fuel: VehicleFuelService,
  ) {}

  async list(db: Kysely<TenantDatabase>, query: FleetStationBillQueryDto): Promise<FleetStationBillDto[]> {
    let q = billQuery(db);
    if (query.supplierId) q = q.where('b.supplier_id', '=', query.supplierId);
    if (query.from) q = q.where('b.bill_date', '>=', query.from);
    if (query.to) q = q.where('b.bill_date', '<=', query.to);
    if (!query.includeVoided) q = q.where('b.status', '=', 'posted');
    const rows = await q.orderBy('b.bill_date', 'desc').orderBy('b.created_at', 'desc').execute();
    return rows.map((row) => toDto(row, []));
  }

  /**
   * One page of the stations' bills (gap #59): tab = posted / voided, station, bill date, branch (the user's branches
   * in SQL), search; totals of the posted bills.
   */
  async page(
    db: Kysely<TenantDatabase>,
    query: FleetStationBillQueryDto,
    scope: ListScope,
    paging: { limit: number; offset: number },
  ): Promise<DocumentPage<FleetStationBillDto>> {
    const result = await pageDocuments<BillRow>(
      db,
      BILL_LIST,
      {
        status: query.status,
        partyId: query.supplierId,
        fromDate: query.fromDate ?? query.from,
        toDate: query.toDate ?? query.to,
        branchId: query.branchId,
        q: query.q,
      },
      scope,
      paging,
    );
    return { ...result, rows: result.rows.map((row) => toDto(row, [])) };
  }

  async get(db: Kysely<TenantDatabase>, id: string): Promise<FleetStationBillDto> {
    const row = await billQuery(db).where('b.id', '=', id).executeTakeFirst();
    if (!row) throw entityNotFound('FLEET_STATION_BILL', id);
    // What the bill was made of — a voided bill keeps the list though its fill-ups are free again.
    return toDto(row, await this.fuel.listByIds(db, row.fuel_log_ids));
  }

  async create(db: Kysely<TenantDatabase>, input: CreateFleetStationBillDto, actor: FleetActor): Promise<FleetStationBillDto> {
    const id = randomUUID();
    await withTransaction(db, async (trx) => {
      const supplier = await this.money.assertOnAccount(trx, input.supplierId, actor);
      await assertDocumentDate(trx, input.billDate);
      const ids = [...new Set(input.fuelLogIds)];
      await lockRowsForUpdate(trx, 'vehicle_fuel_logs', ids);
      const fills = await trx
        .selectFrom('vehicle_fuel_logs as f')
        .innerJoin('vehicles as v', 'v.id', 'f.vehicle_id')
        .select([
          'f.id',
          'f.number',
          'f.status',
          'f.payment_method',
          'f.supplier_id',
          'f.station_bill_id',
          'f.fuel_date',
          'f.amount_minor',
          'f.currency',
          'f.category_id',
          'f.branch_id',
          'v.cost_center_id',
          'v.plate_number',
        ])
        .where('f.id', 'in', ids)
        .execute();
      const missing = ids.find((fid) => !fills.some((f) => f.id === fid));
      if (missing) throw entityNotFound('VEHICLE_FUEL_LOG', missing);
      for (const f of fills) {
        const date = toIsoDay(f.fuel_date);
        if (f.status !== 'posted' || f.payment_method !== 'account' || f.supplier_id !== supplier.id) {
          throw new BusinessRuleError('Not an open fill-up on this station’s account.', { code: 'FLEET.BILL_FILL_NOT_ON_ACCOUNT', params: { number: f.number, station: supplier.name } });
        }
        if (f.station_bill_id) throw new BusinessRuleError('Already billed.', { code: 'FLEET.BILL_FILL_BILLED', params: { number: f.number } });
        if (date < input.periodFrom || date > input.periodTo) {
          throw new BusinessRuleError('Outside the bill period.', { code: 'FLEET.BILL_FILL_OUTSIDE_PERIOD', params: { number: f.number, date } });
        }
      }
      const total = fills.reduce((sum, f) => sum + BigInt(f.amount_minor), 0n);
      const currency = await this.money.companyCurrency(trx);
      if (input.stationTotalMinorUnits && BigInt(input.stationTotalMinorUnits) !== total) {
        const station = BigInt(input.stationTotalMinorUnits);
        throw new BusinessRuleError('The station’s total does not match the fill-ups.', {
          code: 'FLEET.BILL_TOTAL_MISMATCH',
          params: { station: formatMinor(station), selected: formatMinor(total), difference: formatMinor(station - total), currency },
        });
      }

      // One debit per fuel item + vehicle cost centre (each fill-up keeps the item it was recorded with).
      const lines = new Map<string, FleetCostLine>();
      for (const f of fills) {
        const category = await this.money.categoryById(trx, f.category_id, 'fuel');
        const key = `${category.id}|${f.cost_center_id}`;
        const current = lines.get(key);
        lines.set(key, {
          categoryId: category.id,
          categoryName: category.name,
          categoryAccountId: category.chart_of_account_id,
          costCenterId: f.cost_center_id,
          amountMinorUnits: (BigInt(current?.amountMinorUnits ?? '0') + BigInt(f.amount_minor)).toString(),
          description: null,
        });
      }
      const branches = [...new Set(fills.map((f) => f.branch_id))];
      const branchId = branches.length === 1 ? branches[0]! : await mainBranch(trx);
      const fuelCategory = fills[0]?.category_id ?? null;

      const number = await this.numbering.allocateNext(trx, NUMBERING, null);
      await trx
        .insertInto('fleet_station_bills')
        .values({
          id,
          number: number.formatted,
          supplier_id: supplier.id,
          branch_id: branchId,
          bill_date: input.billDate,
          period_from: input.periodFrom,
          period_to: input.periodTo,
          supplier_invoice_number: input.supplierInvoiceNumber ?? null,
          currency,
          total_minor: total.toString(),
          category_id: fuelCategory,
          fuel_log_ids: ids,
          notes: input.notes ?? null,
          created_by: actor.userId,
          void_date: null,
          void_reason: null,
          voided_by: null,
          voided_at: null,
        })
        .execute();
      await trx.updateTable('vehicle_fuel_logs').set({ station_bill_id: id, updated_at: new Date() }).where('id', 'in', ids).execute();
      await this.money.writePosted(trx, actor, id, {
        document: 'station_bill',
        number: number.formatted,
        date: input.billDate,
        branchId,
        currency,
        description: [`فاتورة محطة ${number.formatted} — ${supplier.name}`, input.supplierInvoiceNumber ? `فاتورة المحطة ${input.supplierInvoiceNumber}` : null, `${fills.length} تفويلة`]
          .filter(Boolean)
          .join(' — '),
        credit: { kind: 'supplier', supplierId: supplier.id },
        lines: [...lines.values()],
      });
    });
    return this.get(db, id);
  }

  async void(db: Kysely<TenantDatabase>, id: string, input: VoidFleetCostDto, actor: FleetActor): Promise<FleetStationBillDto> {
    await withTransaction(db, async (trx) => {
      await lockRowsForUpdate(trx, 'fleet_station_bills', [id]);
      const row = await trx.selectFrom('fleet_station_bills').select(['id', 'number', 'status', 'bill_date']).where('id', '=', id).executeTakeFirst();
      if (!row) throw entityNotFound('FLEET_STATION_BILL', id);
      if (row.status === 'voided') throw new BusinessRuleError('Already voided.', { code: 'FLEET.BILL_VOIDED', params: { number: row.number } });
      const voidDate = voidDateFor(toIsoDay(row.bill_date), input.date, localIsoDate());
      await assertDocumentDate(trx, voidDate, { future: true });
      await trx
        .updateTable('fleet_station_bills')
        .set({ status: 'voided', void_date: voidDate, void_reason: input.reason, voided_by: actor.userId, voided_at: new Date(), updated_at: new Date() })
        .where('id', '=', id)
        .execute();
      // The fill-ups are open again, ready for a corrected bill.
      await trx.updateTable('vehicle_fuel_logs').set({ station_bill_id: null, updated_at: new Date() }).where('station_bill_id', '=', id).execute();
      await this.money.writeVoided(trx, actor, id, { document: 'station_bill', number: row.number, voidDate, reason: input.reason });
    });
    return this.get(db, id);
  }
}

async function mainBranch(db: Kysely<TenantDatabase>): Promise<string> {
  const row = await db.selectFrom('branches').select('id').orderBy('is_main', 'desc').orderBy('created_at').executeTakeFirstOrThrow();
  return row.id;
}

function billQuery(db: Kysely<TenantDatabase>) {
  return db
    .selectFrom('fleet_station_bills as b')
    .innerJoin('suppliers as s', 's.id', 'b.supplier_id')
    .selectAll('b')
    .select('s.name as supplier_name');
}

/** The stations' bills in SQL (gap #59); `d` = fleet_station_bills, with billQuery()'s join and columns. */
const BILL_LIST: DocumentListSpec = {
  from: 'fleet_station_bills d JOIN suppliers s ON s.id = d.supplier_id',
  extraColumns: 's.name AS supplier_name',
  dateExpr: 'd.bill_date',
  branchColumn: 'd.branch_id',
  partyColumn: 'd.supplier_id',
  searchColumns: ['d.number', 's.name', 'd.supplier_invoice_number', 'd.notes'],
  orderBy: 'd.bill_date DESC, d.created_at DESC, d.id DESC',
  money: { amount: "CASE WHEN d.status = 'posted' THEN d.total_minor ELSE 0 END", currency: 'd.currency' },
};

type BillRow = Awaited<ReturnType<ReturnType<typeof billQuery>['executeTakeFirstOrThrow']>>;

function toDto(row: BillRow, fillUps: FleetStationBillDto['fillUps']): FleetStationBillDto {
  return {
    id: row.id,
    number: row.number,
    supplierId: row.supplier_id,
    supplierName: row.supplier_name,
    branchId: row.branch_id,
    billDate: toIsoDay(row.bill_date),
    periodFrom: toIsoDay(row.period_from),
    periodTo: toIsoDay(row.period_to),
    supplierInvoiceNumber: row.supplier_invoice_number,
    total: { amountMinorUnits: row.total_minor, currency: row.currency },
    fillUpCount: row.fuel_log_ids.length,
    status: row.status as 'posted' | 'voided',
    notes: row.notes,
    fillUps,
    createdAt: row.created_at,
    voidDate: row.void_date ? toIsoDay(row.void_date) : null,
    voidReason: row.void_reason,
  };
}

function formatMinor(value: bigint): string {
  const sign = value < 0n ? '-' : '';
  const abs = value < 0n ? -value : value;
  return `${sign}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
}
