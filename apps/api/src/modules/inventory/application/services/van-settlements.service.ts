import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import { Money } from '@erp-platform/shared-kernel';
import type {
  ApproveVanSettlementDto,
  UpdateVanSettlementCountDto,
  VanSettlementDto,
  VanSettlementLineDto,
  VanSettlementQueryDto,
  VanSettlementReviewDto,
  VanSettlementSummaryDto,
  VanShortageTreatmentDto,
  VoidVanSettlementDto,
} from '@erp-platform/contracts';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { withTransaction } from '../../../../database/tenant/transaction.util';
import { entityNotFound } from '../../../../shared/errors/entity-errors';
import { OutboxWriterService } from '../../../../shared/outbox/application/services/outbox-writer.service';
import { TreasuryMovementRegistry } from '../../../../shared/treasury/treasury-movements';
import { assertTreasuryAccess } from '../../../../shared/treasury/treasury-access';
import { AppSettingsRepository } from '../../../../shared/app-settings/app-settings.repository';
import { FeatureAvailabilityService } from '../../../../shared/plans/feature-availability.service';
import { FEATURE_KEYS } from '../../../../shared/plans/feature-catalog';
import { assertDocumentDate } from '../../../../shared/time/document-date-guard';
import { assertStockDocumentDate } from '../../../../shared/time/stock-document-date';
import { localIsoDate } from '../../../../shared/time/local-date';
import { lockRowsForUpdate } from '../../../../shared/persistence/row-locks';
import { DAMAGED_LOCATION_CODE, DAMAGED_LOCATION_NAME } from '../../../../shared/catalog/stock-locations';
import { VAN_SHORTAGE_REASON_NAME, vanByWarehouse, type RepVan } from '../../../../shared/vans/rep-vans';
import { documentFiltersOf, pageDocuments, type DocumentListSpec, type DocumentPage } from '../../../../shared/list-scope/paged-documents';
import type { ListScope } from '../../../../shared/list-scope/list-scope';
import {
  VAN_SETTLEMENT_APPROVED,
  VAN_SETTLEMENT_CHARGED_TO_REP,
  VAN_SETTLEMENT_LOAN_WITHDRAWN,
  VAN_SETTLEMENT_VOIDED,
  type VanSettlementApprovedMetadata,
  type VanSettlementChargedMetadata,
  type VanSettlementLoanWithdrawnMetadata,
  type VanSettlementVoidedMetadata,
} from '../../../../shared/events/van-settlement-event';
import { NumberingSequencesService } from '../../../settings/application/services/numbering-sequences.service';
import { STOCK_LOT_REPOSITORY, type StockLotRepository } from '../ports/stock-lot.repository';
import { WAREHOUSE_LOCATION_REPOSITORY, type WarehouseLocationRepository } from '../ports/warehouse-location.repository';
import { DEFAULT_LOCATION_CODE } from '../../domain/warehouse-location.entity';
import {
  addMovement,
  cashBreakdown,
  emptyFlows,
  nextMonth,
  openingOf,
  planCash,
  round4,
  shortageCharge,
  type StockLineFlows,
} from '../../domain/van-settlement';
import { BusinessRuleError } from '../errors';
import { StockMovementsService } from './stock-movements.service';
import { StockTransfersService } from './stock-transfers.service';

const REFERENCE_TYPE = 'van_settlement';
const NUMBERING = { documentType: 'van_settlement', prefix: 'VS-' };

interface Actor {
  schema: string;
  userId: string;
}

type LineRow = Awaited<ReturnType<VanSettlementsService['lineRows']>>[number];

/**
 * The rep's settlement (تسوية المندوب, VS- — migration 0159, owner's design 2026-11-30). One per van, covering
 * the last approved settlement's count → this count. Creating it takes the snapshot: every item / lot on the
 * van with the period's movements and the on-hand as «expected», and the rep's box (his user's personal default
 * treasury) with its expected cash. Selling may go on while the rep counts; what moves after the snapshot falls
 * into the next settlement (like a stocktake, gap #28). «Refresh» takes the snapshot again, keeping the counts.
 *
 * Approval (a supervisor, never the rep himself), in one transaction:
 *  - stock: count − expected per line becomes an adjustment on the van (reference 'van_settlement'); a shortage is
 *    charged to the rep (a loan, at cost or at the selling price — company setting), paid in cash now, or booked
 *    as an expense on the «عجز عربيات المناديب» reason; a surplus is a gain on that reason.
 *  - unload: the lines' unload quantities (all of it with «unload every day» on; the damaged location always) go
 *    back to the van's «load from» warehouse as transfers dispatched now and received there by the storekeeper.
 *  - cash: the hand-over leaves the rep's box for the hand-over box; a shortage is a loan on the rep, cash paid in
 *    now, or an expense (56); a surplus is income (56). These movements show in both boxes' statements.
 *  - Accounting gets one entry for all of it; HR records the loan (one, installments chosen at approval).
 * Void: mirror entries, the stock adjustments and the cash reversed, the loan withdrawn — refused once the unload
 * was received or the loan had any installment paid.
 */
@Injectable()
export class VanSettlementsService {
  constructor(
    @Inject(STOCK_LOT_REPOSITORY) private readonly lots: StockLotRepository,
    @Inject(WAREHOUSE_LOCATION_REPOSITORY) private readonly locations: WarehouseLocationRepository,
    private readonly stockMovements: StockMovementsService,
    private readonly transfers: StockTransfersService,
    private readonly numbering: NumberingSequencesService,
    private readonly outbox: OutboxWriterService,
    private readonly treasuryMovements: TreasuryMovementRegistry,
    private readonly appSettings: AppSettingsRepository,
    private readonly features: FeatureAvailabilityService,
  ) {}

  // ── reading ───────────────────────────────────────────────────────────────

  async list(db: Kysely<TenantDatabase>, query: VanSettlementQueryDto): Promise<VanSettlementSummaryDto[]> {
    let q = this.summaryQuery(db);
    if (query.status) q = q.where('s.status', '=', query.status);
    if (query.vanWarehouseId) q = q.where('s.van_warehouse_id', '=', query.vanWarehouseId);
    if (query.salesRepId) q = q.where('s.sales_rep_id', '=', query.salesRepId);
    const rows = await q.orderBy('s.count_at', 'desc').execute();
    return rows.map(toSummary);
  }

  /**
   * One page of the settlements (gap #59): status tab, van (a rep's own van is forced by the controller), rep,
   * settlement date, branch (the user's branches in SQL), search; totals = cash expected of the non-voided ones,
   * with their shortages (cash short + stock shortage at cost) as the second figure.
   */
  async page(
    db: Kysely<TenantDatabase>,
    query: VanSettlementQueryDto,
    scope: ListScope,
    paging: { limit: number; offset: number },
  ): Promise<DocumentPage<VanSettlementSummaryDto>> {
    const narrow = [
      ...(query.vanWarehouseId ? [sql<boolean>`d.van_warehouse_id = ${query.vanWarehouseId}::uuid`] : []),
      ...(query.salesRepId ? [sql<boolean>`d.sales_rep_id = ${query.salesRepId}::uuid`] : []),
    ];
    const result = await pageDocuments<Parameters<typeof toSummary>[0]>(db, SETTLEMENT_LIST, { ...documentFiltersOf(query), narrow }, scope, paging);
    return { ...result, rows: result.rows.map(toSummary) };
  }

  async vanOf(db: Kysely<TenantDatabase>, id: string): Promise<string> {
    const row = await db.selectFrom('van_settlements').select('van_warehouse_id').where('id', '=', id).executeTakeFirst();
    if (!row) throw entityNotFound('VAN_SETTLEMENT', id);
    return row.van_warehouse_id;
  }

  async get(db: Kysely<TenantDatabase>, id: string): Promise<VanSettlementDto> {
    const row = await this.summaryQuery(db)
      .leftJoin('employees as e', 'e.id', 's.employee_id')
      .leftJoin('treasuries as ct', 'ct.id', 's.cash_treasury_id')
      .leftJoin('treasuries as ht', 'ht.id', 's.hand_over_treasury_id')
      .leftJoin('users as cu', 'cu.id', 's.created_by')
      .leftJoin('users as au', 'au.id', 's.approved_by')
      .leftJoin('stock_transfers as ut', 'ut.id', 's.unload_transfer_id')
      .leftJoin('stock_transfers as udt', 'udt.id', 's.unload_damaged_transfer_id')
      .select([
        's.branch_id',
        's.currency',
        's.period_from',
        's.count_at',
        's.employee_id',
        'e.full_name as employee_name',
        's.cash_treasury_id',
        'ct.name as cash_treasury_name',
        's.cash_opening_minor',
        's.cash_collections_minor',
        's.cash_expenses_minor',
        's.cash_handed_over_minor',
        's.cash_other_minor',
        's.hand_over_minor',
        's.hand_over_treasury_id',
        'ht.name as hand_over_treasury_name',
        's.cash_treatment',
        's.stock_treatment',
        's.stock_price_basis',
        's.stock_shortage_charge_minor',
        's.loan_installments',
        's.loan_first_month',
        's.unload_transfer_id',
        'ut.transfer_number as unload_number',
        's.unload_damaged_transfer_id',
        'udt.transfer_number as unload_damaged_number',
        's.notes',
        'cu.full_name as created_by_name',
        'au.full_name as approved_by_name',
        's.approved_at',
        's.void_date',
        's.void_reason',
      ])
      .where('s.id', '=', id)
      .executeTakeFirst();
    if (!row) throw entityNotFound('VAN_SETTLEMENT', id);
    // Before an approval the employee shown is the rep's current one (an outside agent has none).
    const rep = row.status === 'draft' ? await repDetails(db, row.sales_rep_id) : null;
    const lines = await this.lineRows(db, id);
    const cheques = await db
      .selectFrom('van_settlement_cheques as vc')
      .innerJoin('payments_received as p', 'p.id', 'vc.payment_received_id')
      .innerJoin('customers as c', 'c.id', 'p.customer_id')
      .select([
        'vc.payment_received_id',
        'vc.handed_over',
        'p.payment_number',
        'c.name as customer_name',
        'p.cheque_number',
        'p.cheque_bank',
        'p.cheque_due_date',
        'p.cheque_status',
        'p.amount_amount',
      ])
      .where('vc.settlement_id', '=', id)
      .orderBy('p.payment_number')
      .execute();
    const loan = await db.selectFrom('hr_loans').select(['id', 'number']).where('van_settlement_id', '=', id).executeTakeFirst();
    const unloadDaily = await this.appSettings.get(db, 'sales.vanUnloadDaily');
    return {
      ...toSummary(row),
      branchId: row.branch_id,
      currency: row.currency,
      periodFrom: row.period_from ? new Date(row.period_from).toISOString() : null,
      countAt: new Date(row.count_at).toISOString(),
      employeeId: rep ? rep.employeeId : row.employee_id,
      employeeName: rep ? rep.employeeName : row.employee_name,
      cashTreasuryId: row.cash_treasury_id,
      cashTreasuryName: row.cash_treasury_name,
      cashOpeningMinorUnits: String(row.cash_opening_minor),
      cashCollectionsMinorUnits: String(row.cash_collections_minor),
      cashExpensesMinorUnits: String(row.cash_expenses_minor),
      cashHandedOverMinorUnits: String(row.cash_handed_over_minor),
      cashOtherMinorUnits: String(row.cash_other_minor),
      handOverMinorUnits: String(row.hand_over_minor),
      handOverTreasuryId: row.hand_over_treasury_id,
      handOverTreasuryName: row.hand_over_treasury_name,
      suggestedHandOverTreasuryId:
        row.status === 'draft' ? await suggestedHandOverBox(db, row.branch_id, row.currency, row.cash_treasury_id) : null,
      cashTreatment: row.cash_treatment as VanShortageTreatmentDto | null,
      stockTreatment: row.stock_treatment as VanShortageTreatmentDto | null,
      stockPriceBasis: row.stock_price_basis as 'cost' | 'selling' | null,
      stockShortageChargeMinorUnits: String(row.stock_shortage_charge_minor),
      loanId: loan?.id ?? null,
      loanNumber: loan?.number ?? null,
      loanInstallments: row.loan_installments,
      loanFirstMonth: row.loan_first_month ? row.loan_first_month.slice(0, 7) : null,
      unloadTransferId: row.unload_transfer_id,
      unloadTransferNumber: row.unload_number,
      unloadDamagedTransferId: row.unload_damaged_transfer_id,
      unloadDamagedTransferNumber: row.unload_damaged_number,
      unloadDaily,
      notes: row.notes,
      createdByName: row.created_by_name,
      approvedByName: row.approved_by_name,
      approvedAt: row.approved_at ? new Date(row.approved_at).toISOString() : null,
      voidDate: row.void_date,
      voidReason: row.void_reason,
      lines: lines.map(toLineDto),
      cheques: cheques.map((c) => ({
        paymentReceivedId: c.payment_received_id,
        paymentNumber: c.payment_number,
        customerName: c.customer_name,
        chequeNumber: c.cheque_number,
        chequeBank: c.cheque_bank,
        dueDate: c.cheque_due_date,
        chequeStatus: c.cheque_status,
        amountMinorUnits: String(c.amount_amount),
        handedOver: c.handed_over,
      })),
    };
  }

  /** For review only: the period's credit sales of the rep per customer, and the returns that came into the van. */
  async review(db: Kysely<TenantDatabase>, id: string): Promise<VanSettlementReviewDto> {
    const s = await db
      .selectFrom('van_settlements')
      .select(['sales_rep_id', 'van_warehouse_id', 'period_from', 'count_at', 'currency'])
      .where('id', '=', id)
      .executeTakeFirst();
    if (!s) throw entityNotFound('VAN_SETTLEMENT', id);
    const from = s.period_from ?? new Date(0);
    const credit = await sql<{ customer_id: string; customer_name: string; invoices: string; total: string; unpaid: string }>`
      SELECT c.id AS customer_id, c.name AS customer_name, count(*)::text AS invoices,
             sum(si.grand_total)::text AS total,
             sum(si.grand_total - coalesce(paid.amount, 0))::text AS unpaid
        FROM sales_invoices si
        JOIN sales_orders so ON so.id = si.sales_order_id
        JOIN customers c ON c.id = so.customer_id
        LEFT JOIN LATERAL (
          SELECT sum(pa.allocated_amount_amount) AS amount
            FROM payment_allocations pa
            JOIN payments_received p ON p.id = pa.payment_received_id
           WHERE pa.sales_invoice_id = si.id AND p.status = 'posted'
        ) paid ON true
       WHERE si.sales_rep_id = ${s.sales_rep_id}
         AND si.status = 'posted'
         AND si.total_currency = ${s.currency}
         AND si.created_at > ${from} AND si.created_at <= ${s.count_at}
       GROUP BY c.id, c.name
      HAVING sum(si.grand_total - coalesce(paid.amount, 0)) > 0
       ORDER BY c.name
    `.execute(db);
    const returns = await sql<{ id: string; number: string; return_date: string | null; customer_name: string }>`
      SELECT DISTINCT r.id, r.return_number AS number, r.return_date::text AS return_date, c.name AS customer_name
        FROM stock_movements m
        JOIN sales_returns r ON r.id = m.reference_id
        JOIN deliveries d ON d.id = r.delivery_id
        JOIN sales_orders so ON so.id = d.sales_order_id
        JOIN customers c ON c.id = so.customer_id
       WHERE m.warehouse_id = ${s.van_warehouse_id}
         AND m.reference_type = 'sales_return'
         AND m.created_at > ${from} AND m.created_at <= ${s.count_at}
       ORDER BY number
    `.execute(db);
    return {
      creditByCustomer: credit.rows.map((r) => ({
        customerId: r.customer_id,
        customerName: r.customer_name,
        invoiceCount: Number(r.invoices),
        totalMinorUnits: String(r.total).split('.')[0]!,
        unpaidMinorUnits: String(r.unpaid).split('.')[0]!,
      })),
      returns: returns.rows.map((r) => ({
        id: r.id,
        number: r.number,
        date: r.return_date,
        customerName: r.customer_name,
      })),
    };
  }

  // ── the draft ─────────────────────────────────────────────────────────────

  async create(db: Kysely<TenantDatabase>, van: RepVan, notes: string | null, userId: string): Promise<VanSettlementDto> {
    if (!van.isActive) {
      throw new BusinessRuleError(`Van "${van.warehouseName}" is inactive.`, {
        code: 'STOCK_TRANSFER.WAREHOUSE_INACTIVE',
        params: { name: van.warehouseName },
      });
    }
    const open = await db
      .selectFrom('van_settlements')
      .select('number')
      .where('van_warehouse_id', '=', van.warehouseId)
      .where('status', '=', 'draft')
      .executeTakeFirst();
    if (open) {
      throw new BusinessRuleError(`Settlement ${open.number} of this van is still open.`, {
        code: 'VAN_SETTLEMENT.ALREADY_OPEN',
        params: { number: open.number },
      });
    }
    const rep = await repDetails(db, van.salesRepId);
    const id = randomUUID();
    await withTransaction(db, async (trx) => {
      await this.numbering.ensureTenantWide(trx, NUMBERING.documentType, { prefix: NUMBERING.prefix, paddingLength: 5 });
      const allocated = await this.numbering.allocateNext(trx, NUMBERING.documentType, null);
      await trx
        .insertInto('van_settlements')
        .values({
          id,
          number: allocated.formatted,
          van_warehouse_id: van.warehouseId,
          sales_rep_id: van.salesRepId,
          branch_id: van.branchId,
          settlement_date: localIsoDate(),
          count_at: new Date(),
          currency: await companyCurrency(trx),
          cash_treasury_id: rep.boxId,
          notes: notes?.trim() || null,
          created_by: userId,
        })
        .execute();
      await this.snapshot(trx, id);
    });
    return this.get(db, id);
  }

  /** Takes the snapshot again (after more sales while counting); the counts and hand-added lines stay. */
  async refresh(db: Kysely<TenantDatabase>, id: string): Promise<VanSettlementDto> {
    await withTransaction(db, async (trx) => {
      await this.lockDraft(trx, id);
      await this.snapshot(trx, id);
    });
    return this.get(db, id);
  }

  async updateCount(db: Kysely<TenantDatabase>, id: string, input: UpdateVanSettlementCountDto): Promise<VanSettlementDto> {
    await withTransaction(db, async (trx) => {
      const s = await this.lockDraft(trx, id);
      for (const line of input.lines ?? []) {
        const patch: { counted?: string | null; unload?: string } = {};
        if (line.counted !== undefined) patch.counted = line.counted === null ? null : String(round4(line.counted));
        if (line.unload !== undefined) patch.unload = String(round4(line.unload));
        if (Object.keys(patch).length === 0) continue;
        const updated = await trx.updateTable('van_settlement_lines').set(patch).where('id', '=', line.id).where('settlement_id', '=', id).executeTakeFirst();
        if (!updated.numUpdatedRows) throw entityNotFound('VAN_SETTLEMENT_LINE', line.id);
      }
      if (input.removeLineIds?.length) {
        // Only lines added by hand: the snapshot's lines are counted (a zero is a count too).
        await trx
          .deleteFrom('van_settlement_lines')
          .where('settlement_id', '=', id)
          .where('id', 'in', input.removeLineIds)
          .where('added_by_hand', '=', true)
          .execute();
      }
      if (input.addLines?.length) await this.addLines(trx, s, input.addLines);
      for (const cheque of input.chequesHandedOver ?? []) {
        await trx
          .updateTable('van_settlement_cheques')
          .set({ handed_over: cheque.handedOver })
          .where('settlement_id', '=', id)
          .where('payment_received_id', '=', cheque.paymentReceivedId)
          .execute();
      }
      const header: { cash_counted_minor?: string | null; hand_over_minor?: string; notes?: string | null; updated_at: Date } = { updated_at: new Date() };
      if (input.cashCountedMinorUnits !== undefined) {
        if (!s.cash_treasury_id && input.cashCountedMinorUnits !== null) {
          throw new BusinessRuleError('The rep has no box of his own to count.', { code: 'VAN_SETTLEMENT.NO_CASH_BOX' });
        }
        header.cash_counted_minor = input.cashCountedMinorUnits;
        // The whole count is handed over unless a hand-over is given.
        if (input.handOverMinorUnits === undefined) header.hand_over_minor = input.cashCountedMinorUnits ?? '0';
      }
      if (input.handOverMinorUnits !== undefined) header.hand_over_minor = input.handOverMinorUnits;
      if (input.notes !== undefined) header.notes = input.notes?.trim() || null;
      const counted = header.cash_counted_minor !== undefined ? header.cash_counted_minor : s.cash_counted_minor;
      const handOver = BigInt(header.hand_over_minor ?? s.hand_over_minor);
      if (handOver > BigInt(counted ?? '0')) {
        throw new BusinessRuleError('The rep can only hand over the cash he counted.', { code: 'VAN_SETTLEMENT.HAND_OVER_ABOVE_COUNT' });
      }
      await trx.updateTable('van_settlements').set(header).where('id', '=', id).execute();
    });
    return this.get(db, id);
  }

  async delete(db: Kysely<TenantDatabase>, id: string): Promise<void> {
    await withTransaction(db, async (trx) => {
      await this.lockDraft(trx, id);
      await trx.deleteFrom('van_settlements').where('id', '=', id).execute();
    });
  }

  // ── approval ──────────────────────────────────────────────────────────────

  async approve(db: Kysely<TenantDatabase>, id: string, input: ApproveVanSettlementDto, actor: Actor): Promise<VanSettlementDto> {
    const hrOn = await this.features.isEnabled(db, actor.schema, FEATURE_KEYS.HR);
    await withTransaction(db, async (trx) => {
      const s = await this.lockDraft(trx, id);
      const rep = await repDetails(trx, s.sales_rep_id);
      if (rep.userId && rep.userId === actor.userId) {
        throw new BusinessRuleError('A rep cannot approve his own settlement.', { code: 'VAN_SETTLEMENT.SELF_APPROVAL' });
      }
      const van = await vanByWarehouse(trx, s.van_warehouse_id);
      if (!van) throw entityNotFound('WAREHOUSE', s.van_warehouse_id);
      await assertStockDocumentDate(trx, s.settlement_date);
      await assertDocumentDate(trx, s.settlement_date);
      const settings = await this.appSettings.getMany(trx, ['sales.vanUnloadDaily', 'sales.vanShortagePrice']);
      const unloadDaily = settings['sales.vanUnloadDaily'];
      const basis = settings['sales.vanShortagePrice'] as 'cost' | 'selling';

      const lines = await this.lineRows(trx, id);
      const uncounted = lines.filter((line) => line.counted === null).length;
      if (uncounted > 0) {
        throw new BusinessRuleError(`${uncounted} line(s) are not counted yet.`, { code: 'VAN_SETTLEMENT.UNCOUNTED', params: { count: uncounted } });
      }
      if (s.cash_treasury_id && s.cash_counted_minor === null) {
        throw new BusinessRuleError('Count the cash first.', { code: 'VAN_SETTLEMENT.CASH_NOT_COUNTED' });
      }

      // ── stock differences ──
      const shortages = lines.filter((line) => round4(Number(line.counted) - Number(line.expected)) < 0);
      const surpluses = lines.filter((line) => round4(Number(line.counted) - Number(line.expected)) > 0);
      const defaultTreatment = rep.employeeId ? 'rep' : 'expense';
      const stockTreatment = shortages.length ? (input.stockTreatment ?? defaultTreatment) : null;
      const cashDifference = s.cash_treasury_id ? BigInt(s.cash_counted_minor!) - BigInt(s.cash_expected_minor) : 0n;
      const cashTreatment = cashDifference < 0n ? (input.cashTreatment ?? defaultTreatment) : null;
      if (stockTreatment === 'rep' || cashTreatment === 'rep') {
        if (!rep.employeeId) {
          throw new BusinessRuleError(`Rep "${rep.name}" is not linked to an employee.`, {
            code: 'VAN_SETTLEMENT.REP_NOT_EMPLOYEE',
            params: { rep: rep.name },
          });
        }
        if (!hrOn) throw new BusinessRuleError('HR is switched off.', { code: 'VAN_SETTLEMENT.HR_OFF' });
      }

      await this.stockMovements.lockVariants(trx, lines.map((line) => line.product_variant_id));
      const stockByVariant = new Map<string, { shortage: bigint; surplus: bigint }>();
      let shortageCost = 0n;
      let shortageChargeTotal = 0n;
      let surplusCost = 0n;
      const prices = basis === 'selling' ? await salePrices(trx, shortages.map((line) => line.product_variant_id)) : new Map<string, bigint>();
      for (const line of [...shortages, ...surpluses]) {
        const delta = round4(Number(line.counted) - Number(line.expected));
        const quantity = Math.abs(delta);
        const lotId =
          line.lot_number && delta < 0 ? (await this.lots.findByVariantAndLotNumber(trx, line.product_variant_id, line.lot_number))?.id : undefined;
        const movement = await this.stockMovements.recordMovement(trx, {
          productVariantId: line.product_variant_id,
          locationId: line.location_id,
          movementType: delta > 0 ? 'adjustment_increase' : 'adjustment_decrease',
          quantity,
          lotNumber: delta > 0 ? (line.lot_number ?? undefined) : undefined,
          expiryDate: delta > 0 && line.expiry_date ? new Date(`${line.expiry_date}T00:00:00`) : undefined,
          lotId,
          referenceType: REFERENCE_TYPE,
          referenceId: id,
          notes: s.number,
          createdBy: actor.userId,
          movementDate: s.settlement_date,
        });
        const value = (movement.totalCost ?? (movement.unitCost ?? movement.resultingAverageCost).multiplyByQuantity(quantity)).toMinorUnits();
        const entry = stockByVariant.get(line.product_variant_id) ?? { shortage: 0n, surplus: 0n };
        let charge: bigint | null = null;
        if (delta < 0) {
          entry.shortage += value;
          shortageCost += value;
          charge = shortageCharge(quantity, value, prices.get(line.product_variant_id) ?? null, basis);
          shortageChargeTotal += charge;
        } else {
          entry.surplus += value;
          surplusCost += value;
        }
        stockByVariant.set(line.product_variant_id, entry);
        await trx
          .updateTable('van_settlement_lines')
          .set({ difference_cost_minor: String(delta < 0 ? -value : value), difference_charge_minor: charge === null ? null : String(charge) })
          .where('id', '=', line.id)
          .execute();
      }

      // ── cash ──
      const handOver = BigInt(s.hand_over_minor);
      const cash = planCash({
        expected: BigInt(s.cash_expected_minor),
        counted: s.cash_treasury_id ? BigInt(s.cash_counted_minor!) : 0n,
        handOver,
        treatment: cashTreatment,
      });
      const stockPaidIn = stockTreatment === 'paid' ? shortageChargeTotal : 0n;
      const paidIn = cash.paidIn + stockPaidIn;
      let handOverBoxId: string | null = null;
      if (handOver > 0n || paidIn > 0n) {
        handOverBoxId = input.handOverTreasuryId ?? (await suggestedHandOverBox(trx, s.branch_id, s.currency, s.cash_treasury_id));
        if (!handOverBoxId) throw new BusinessRuleError('Choose the box the cash is handed over to.', { code: 'VAN_SETTLEMENT.NO_HAND_OVER_BOX' });
        await assertHandOverBox(trx, handOverBoxId, s.currency, s.cash_treasury_id);
        await assertTreasuryAccess(trx, actor.userId, handOverBoxId, 'deposit');
      }
      if (s.cash_treasury_id) await this.treasuryMovements.assertCanWithdraw(trx, s.cash_treasury_id, cash.outOfRepBox);

      // ── unload ──
      const unloadOf = (line: LineRow) => (unloadDaily || line.is_damaged ? Number(line.counted) : Number(line.unload));
      for (const line of lines) {
        if (unloadOf(line) > Number(line.counted) + 1e-9) {
          throw new BusinessRuleError('An unload is more than what was counted.', { code: 'VAN_SETTLEMENT.UNLOAD_ABOVE_COUNT' });
        }
      }
      const toUnload = lines.filter((line) => unloadOf(line) > 0);
      let unloadTransferId: string | null = null;
      let unloadDamagedTransferId: string | null = null;
      if (toUnload.length > 0) {
        if (!van.loadFromWarehouseId) {
          throw new BusinessRuleError(`Van "${van.warehouseName}" has no warehouse to unload into.`, {
            code: 'VAN_SETTLEMENT.NO_UNLOAD_TARGET',
            params: { name: van.warehouseName },
          });
        }
        const ctx = { schema: actor.schema, userId: actor.userId };
        const main = toUnload.filter((line) => !line.is_damaged);
        const damaged = toUnload.filter((line) => line.is_damaged);
        if (main.length) {
          unloadTransferId = await this.unload(trx, s, van.loadFromWarehouseId, main, unloadOf, null, null, ctx);
        }
        if (damaged.length) {
          const targetDamaged = await this.damagedLocation(trx, van.loadFromWarehouseId);
          unloadDamagedTransferId = await this.unload(trx, s, van.loadFromWarehouseId, damaged, unloadOf, damaged[0]!.location_id, targetDamaged, ctx);
        }
      }
      for (const line of lines) {
        await trx.updateTable('van_settlement_lines').set({ unload: String(unloadOf(line)) }).where('id', '=', line.id).execute();
      }

      // ── the loan ──
      const loan = cash.toLoan + (stockTreatment === 'rep' ? shortageChargeTotal : 0n);
      const installments = loan > 0n ? (input.loanInstallments ?? 1) : null;
      const firstMonth = loan > 0n ? (input.loanFirstMonth ? `${input.loanFirstMonth}-01` : nextMonth(s.settlement_date)) : null;
      if (installments !== null && BigInt(installments) > loan) {
        throw new BusinessRuleError('The loan must be repaid in 1 to 120 monthly installments.', { code: 'HR_LOAN.BAD_SCHEDULE' });
      }

      await trx
        .updateTable('van_settlements')
        .set({
          status: 'approved',
          approved_by: actor.userId,
          approved_at: new Date(),
          updated_at: new Date(),
          employee_id: rep.employeeId,
          hand_over_treasury_id: handOverBoxId,
          cash_treatment: cashTreatment,
          stock_treatment: stockTreatment,
          stock_price_basis: shortages.length ? basis : null,
          stock_shortage_cost_minor: String(shortageCost),
          stock_shortage_charge_minor: String(shortageChargeTotal),
          stock_surplus_cost_minor: String(surplusCost),
          loan_minor: String(loan),
          loan_installments: installments,
          loan_first_month: firstMonth,
          unload_transfer_id: unloadTransferId,
          unload_damaged_transfer_id: unloadDamagedTransferId,
        })
        .where('id', '=', id)
        .execute();

      const anyMoney = handOver > 0n || cash.difference !== 0n || shortageCost > 0n || surplusCost > 0n;
      if (anyMoney) {
        const reason = await trx.selectFrom('stock_adjustment_reasons').select('account_id').where('name', '=', VAN_SHORTAGE_REASON_NAME).executeTakeFirst();
        const metadata: VanSettlementApprovedMetadata = {
          number: s.number,
          date: s.settlement_date,
          currency: s.currency,
          repName: rep.name,
          branchId: s.branch_id,
          employeeId: rep.employeeId,
          cashTreasuryId: s.cash_treasury_id,
          handOverTreasuryId: handOverBoxId,
          handOverMinorUnits: String(handOver),
          cashDifferenceMinorUnits: String(cash.difference),
          cashTreatment,
          stockTreatment,
          reasonAccountId: reason?.account_id ?? null,
          stock: [...stockByVariant].map(([productVariantId, v]) => ({
            productVariantId,
            shortageCostMinorUnits: String(v.shortage),
            surplusCostMinorUnits: String(v.surplus),
          })),
          stockChargeMinorUnits: String(shortageChargeTotal),
        };
        await this.writeEvent(trx, VAN_SETTLEMENT_APPROVED, actor, id, 'approved', metadata);
      }
      if (loan > 0n) {
        const charged: VanSettlementChargedMetadata = {
          settlementId: id,
          number: s.number,
          date: s.settlement_date,
          employeeId: rep.employeeId!,
          currency: s.currency,
          amountMinorUnits: String(loan),
          installments: installments!,
          firstMonth: firstMonth!,
          reason: `عجز تسوية المندوب ${s.number}`,
        };
        await this.writeEvent(trx, VAN_SETTLEMENT_CHARGED_TO_REP, actor, id, 'charged_to_rep', charged);
      }
    });
    return this.get(db, id);
  }

  // ── void ──────────────────────────────────────────────────────────────────

  async void(db: Kysely<TenantDatabase>, id: string, input: VoidVanSettlementDto, actor: Actor): Promise<VanSettlementDto> {
    await withTransaction(db, async (trx) => {
      await lockRowsForUpdate(trx, 'van_settlements', [id]);
      const s = await trx.selectFrom('van_settlements').selectAll().where('id', '=', id).executeTakeFirst();
      if (!s) throw entityNotFound('VAN_SETTLEMENT', id);
      if (s.status !== 'approved') throw wrongStatus(s.number, s.status);
      const voidDate = input.date ?? localIsoDate();
      if (voidDate < s.settlement_date) {
        throw new BusinessRuleError('The void date is before the settlement.', { code: 'VAN_SETTLEMENT.VOID_BEFORE_DATE', params: { date: s.settlement_date } });
      }
      await assertDocumentDate(trx, voidDate, { future: true });
      await assertStockDocumentDate(trx, voidDate);

      // The unload: undone while still on its way; once the storekeeper received it, the goods are his.
      for (const transferId of [s.unload_transfer_id, s.unload_damaged_transfer_id]) {
        if (!transferId) continue;
        const transfer = await trx.selectFrom('stock_transfers').select(['status', 'transfer_number']).where('id', '=', transferId).executeTakeFirstOrThrow();
        if (transfer.status === 'received') {
          throw new BusinessRuleError(`Unload ${transfer.transfer_number} was already received.`, {
            code: 'VAN_SETTLEMENT.UNLOAD_RECEIVED',
            params: { number: transfer.transfer_number },
          });
        }
        if (transfer.status === 'in_transit') await this.transfers.cancel(trx, transferId, { schema: actor.schema, userId: actor.userId });
      }

      // The loan: withdrawn only while nothing of it was paid (payroll or cash).
      const loan = await trx
        .selectFrom('hr_loans as l')
        .leftJoin('hr_loan_installments as i', 'i.loan_id', 'l.id')
        .select(['l.number', (eb) => eb.fn.coalesce(eb.fn.sum<string>('i.paid_minor'), eb.val('0')).as('paid')])
        .where('l.van_settlement_id', '=', id)
        .where('l.status', 'in', ['active', 'closed'])
        .groupBy('l.number')
        .executeTakeFirst();
      if (loan && BigInt(loan.paid) > 0n) {
        throw new BusinessRuleError(`Loan ${loan.number} from this settlement was partly paid.`, {
          code: 'VAN_SETTLEMENT.LOAN_PAID',
          params: { number: loan.number },
        });
      }

      // The stock differences, back at the value they were booked at.
      const lines = (await this.lineRows(trx, id)).filter((line) => line.difference_cost_minor !== null && line.difference_cost_minor !== '0');
      await this.stockMovements.lockVariants(trx, lines.map((line) => line.product_variant_id));
      for (const line of lines) {
        const value = BigInt(line.difference_cost_minor!);
        const quantity = Math.abs(round4(Number(line.counted) - Number(line.expected)));
        if (quantity === 0) continue;
        const wasShortage = value < 0n;
        const lotId =
          line.lot_number && !wasShortage ? (await this.lots.findByVariantAndLotNumber(trx, line.product_variant_id, line.lot_number))?.id : undefined;
        const total = Money.fromMinorUnits(Number(wasShortage ? -value : value), s.currency);
        await this.stockMovements.recordMovement(trx, {
          productVariantId: line.product_variant_id,
          locationId: line.location_id,
          movementType: wasShortage ? 'adjustment_increase' : 'adjustment_decrease',
          quantity,
          unitCost: wasShortage ? total.divideByQuantity(quantity) : undefined,
          totalCost: wasShortage ? total : undefined,
          lotNumber: wasShortage ? (line.lot_number ?? undefined) : undefined,
          lotId,
          referenceType: REFERENCE_TYPE,
          referenceId: id,
          notes: `${s.number} — إلغاء`,
          createdBy: actor.userId,
          movementDate: voidDate,
        });
      }

      // The cash: what went into the hand-over box comes back out of it (and a surplus out of the rep's box).
      const cash = planCash({
        expected: BigInt(s.cash_expected_minor),
        counted: s.cash_treasury_id ? BigInt(s.cash_counted_minor ?? '0') : 0n,
        handOver: BigInt(s.hand_over_minor),
        treatment: s.cash_treatment as VanShortageTreatmentDto | null,
      });
      const stockPaidIn = s.stock_treatment === 'paid' ? BigInt(s.stock_shortage_charge_minor) : 0n;
      await this.treasuryMovements.assertCanWithdraw(trx, s.hand_over_treasury_id, BigInt(s.hand_over_minor) + cash.paidIn + stockPaidIn);
      if (s.cash_treasury_id && cash.outOfRepBox < 0n) await this.treasuryMovements.assertCanWithdraw(trx, s.cash_treasury_id, -cash.outOfRepBox);

      await trx
        .updateTable('van_settlements')
        .set({ status: 'voided', void_date: voidDate, void_reason: input.reason.trim(), voided_by: actor.userId, voided_at: new Date(), updated_at: new Date() })
        .where('id', '=', id)
        .execute();
      const hadEntry = BigInt(s.hand_over_minor) > 0n || cash.difference !== 0n || BigInt(s.stock_shortage_cost_minor) > 0n || BigInt(s.stock_surplus_cost_minor) > 0n;
      if (hadEntry) {
        const metadata: VanSettlementVoidedMetadata = { number: s.number, voidDate, reason: input.reason.trim() };
        await this.writeEvent(trx, VAN_SETTLEMENT_VOIDED, actor, id, 'voided', metadata);
      }
      if (BigInt(s.loan_minor) > 0n) {
        const withdrawn: VanSettlementLoanWithdrawnMetadata = { settlementId: id, number: s.number, voidDate, reason: input.reason.trim() };
        await this.writeEvent(trx, VAN_SETTLEMENT_LOAN_WITHDRAWN, actor, id, 'loan_withdrawn', withdrawn);
      }
    });
    return this.get(db, id);
  }

  /**
   * «Unload every day» (company setting): a van that moved stock on an earlier day than today, after its last
   * approved settlement's count, can't be loaded again until that day is settled (Odoo's one open load). The
   * settlement's own movements (its differences and unload) don't count.
   */
  async assertPreviousDaySettled(db: Kysely<TenantDatabase>, van: RepVan): Promise<void> {
    if (!(await this.appSettings.get(db, 'sales.vanUnloadDaily'))) return;
    const last = await db
      .selectFrom('van_settlements')
      .select(['count_at'])
      .where('van_warehouse_id', '=', van.warehouseId)
      .where('status', '=', 'approved')
      .orderBy('count_at', 'desc')
      .executeTakeFirst();
    const unloads = db
      .selectFrom('van_settlements')
      .select('unload_transfer_id as id')
      .where('van_warehouse_id', '=', van.warehouseId)
      .where('unload_transfer_id', 'is not', null)
      .union(
        db
          .selectFrom('van_settlements')
          .select('unload_damaged_transfer_id as id')
          .where('van_warehouse_id', '=', van.warehouseId)
          .where('unload_damaged_transfer_id', 'is not', null),
      );
    let q = db
      .selectFrom('stock_movements as m')
      .select('m.movement_date')
      .where('m.warehouse_id', '=', van.warehouseId)
      .where('m.movement_date', '<', localIsoDate())
      .where((eb) => eb.or([eb('m.reference_type', 'is', null), eb('m.reference_type', '<>', REFERENCE_TYPE)]))
      .where((eb) => eb.or([eb('m.reference_id', 'is', null), eb('m.reference_id', 'not in', unloads)]));
    if (last) q = q.where('m.created_at', '>', last.count_at);
    const unsettled = await q.orderBy('m.movement_date').limit(1).executeTakeFirst();
    if (unsettled) {
      throw new BusinessRuleError(`Van "${van.warehouseName}" has an unsettled day (${unsettled.movement_date}).`, {
        code: 'VAN_SETTLEMENT.PREVIOUS_DAY_OPEN',
        params: { name: van.warehouseName, date: unsettled.movement_date },
      });
    }
  }

  // ── internals ─────────────────────────────────────────────────────────────

  /** Fills the settlement's lines, cheques and expected cash from the van and the rep's box, at `now()`. */
  private async snapshot(trx: Kysely<TenantDatabase>, id: string): Promise<void> {
    const s = await trx.selectFrom('van_settlements').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
    // A sale from the van moves its stock through the outbox a moment after it is posted, while its cash is
    // already in the rep's box. A snapshot taken in between expects goods that were sold, and the rep's real
    // count would show a false shortage charged to him: wait until the van's stock is up to date.
    const pending = await trx
      .selectFrom('outbox_events')
      .select(sql<string>`count(*)`.as('count'))
      .where('status', 'in', ['pending', 'processing', 'failed'])
      // Only events whose listener moves stock (Inventory's own follow-ups, e.g. the cost of sales, come after).
      .where('event_type', 'in', ['sales.delivery.confirmed', 'sales.sales_return.confirmed', 'purchases.goods_receipt.confirmed', 'purchases.purchase_return.confirmed'])
      .where(sql<string>`payload->'metadata'->>'warehouseId'`, '=', s.van_warehouse_id)
      .executeTakeFirstOrThrow();
    if (Number(pending.count) > 0) {
      throw new BusinessRuleError(`The van still has ${pending.count} stock movement(s) being recorded.`, {
        code: 'VAN_SETTLEMENT.STOCK_PENDING',
        params: { count: Number(pending.count) },
      });
    }
    const countAt = (await sql<{ now: Date }>`SELECT now() AS now`.execute(trx)).rows[0]!.now;
    const last = await trx
      .selectFrom('van_settlements')
      .select('count_at')
      .where('van_warehouse_id', '=', s.van_warehouse_id)
      .where('status', '=', 'approved')
      .where('count_at', '<', countAt)
      .orderBy('count_at', 'desc')
      .executeTakeFirst();
    const periodFrom = last?.count_at ?? null;

    // Stock: on hand per item / location / lot, and the period's movements.
    const onHand = await sql<{ product_variant_id: string; location_id: string; lot_number: string | null; expiry_date: string | null; quantity: string }>`
      SELECT sl.product_variant_id, sl.location_id, NULL::text AS lot_number, NULL::text AS expiry_date, sl.quantity_on_hand::text AS quantity
        FROM stock_levels sl
        JOIN product_variants v ON v.id = sl.product_variant_id
        JOIN products p ON p.id = v.product_id
       WHERE sl.warehouse_id = ${s.van_warehouse_id} AND sl.quantity_on_hand <> 0 AND p.tracking_type = 'none'
      UNION ALL
      SELECT l.product_variant_id, ll.location_id, l.lot_number, to_char(l.expiry_date, 'YYYY-MM-DD'), ll.quantity_on_hand::text
        FROM stock_lot_levels ll
        JOIN stock_lots l ON l.id = ll.stock_lot_id
        JOIN product_variants v ON v.id = l.product_variant_id
        JOIN products p ON p.id = v.product_id
       WHERE ll.warehouse_id = ${s.van_warehouse_id} AND ll.quantity_on_hand <> 0 AND p.tracking_type <> 'none'
    `.execute(trx);
    let moves = trx
      .selectFrom('stock_movements as m')
      .innerJoin('product_variants as v', 'v.id', 'm.product_variant_id')
      .innerJoin('products as p', 'p.id', 'v.product_id')
      .leftJoin('stock_lots as l', 'l.id', 'm.stock_lot_id')
      .select(['m.id', 'm.product_variant_id', 'm.location_id', 'm.movement_type', 'm.reference_type', 'm.quantity', 'm.stock_lot_id', 'l.lot_number', 'l.expiry_date', 'p.tracking_type'])
      .where('m.warehouse_id', '=', s.van_warehouse_id)
      .where('m.created_at', '<=', countAt);
    if (periodFrom) moves = moves.where('m.created_at', '>', periodFrom);
    const movements = await moves.execute();
    const split = movements.filter((m) => m.tracking_type !== 'none' && !m.stock_lot_id).map((m) => m.id);
    const consumptions = split.length
      ? await trx
          .selectFrom('stock_lot_consumptions as c')
          .innerJoin('stock_lots as l', 'l.id', 'c.stock_lot_id')
          .select(['c.stock_movement_id', 'c.quantity', 'l.lot_number', 'l.expiry_date'])
          .where('c.stock_movement_id', 'in', split)
          .execute()
      : [];

    const keyOf = (variant: string, location: string, lot: string | null) => `${variant}|${location}|${lot ?? ''}`;
    const fresh = new Map<string, { variant: string; location: string; lot: string | null; expiry: string | null; expected: number; flows: StockLineFlows }>();
    const slot = (variant: string, location: string, lot: string | null, expiry: string | null) => {
      const key = keyOf(variant, location, lot);
      let entry = fresh.get(key);
      if (!entry) {
        entry = { variant, location, lot, expiry, expected: 0, flows: emptyFlows() };
        fresh.set(key, entry);
      }
      if (!entry.expiry && expiry) entry.expiry = expiry;
      return entry;
    };
    for (const row of onHand.rows) slot(row.product_variant_id, row.location_id, row.lot_number, row.expiry_date).expected = round4(Number(row.quantity));
    for (const m of movements) {
      if (m.tracking_type !== 'none' && !m.stock_lot_id) {
        for (const c of consumptions.filter((candidate) => candidate.stock_movement_id === m.id)) {
          addMovement(slot(m.product_variant_id, m.location_id, c.lot_number, isoDay(c.expiry_date)).flows, m.movement_type, m.reference_type, Number(c.quantity));
        }
        continue;
      }
      addMovement(slot(m.product_variant_id, m.location_id, m.lot_number ?? null, isoDay(m.expiry_date)).flows, m.movement_type, m.reference_type, Number(m.quantity));
    }

    const existing = await trx.selectFrom('van_settlement_lines').selectAll().where('settlement_id', '=', id).execute();
    const kept = new Map(existing.map((line) => [keyOf(line.product_variant_id, line.location_id, line.lot_number), line]));
    for (const [key, entry] of fresh) {
      const values = {
        expiry_date: entry.expiry,
        opening: String(openingOf(entry.expected, entry.flows)),
        loaded: String(entry.flows.loaded),
        returned: String(entry.flows.returned),
        sold: String(entry.flows.sold),
        transferred_out: String(entry.flows.transferredOut),
        adjusted: String(entry.flows.adjusted),
        expected: String(entry.expected),
      };
      const old = kept.get(key);
      if (old) {
        await trx.updateTable('van_settlement_lines').set({ ...values, added_by_hand: false }).where('id', '=', old.id).execute();
        kept.delete(key);
      } else {
        await trx
          .insertInto('van_settlement_lines')
          .values({ id: randomUUID(), settlement_id: id, product_variant_id: entry.variant, location_id: entry.location, lot_number: entry.lot, ...values })
          .execute();
      }
    }
    // A line no longer on the van: kept when it was counted or added by hand (as nothing expected), else dropped.
    for (const old of kept.values()) {
      if (old.counted === null && !old.added_by_hand) {
        await trx.deleteFrom('van_settlement_lines').where('id', '=', old.id).execute();
      } else {
        await trx
          .updateTable('van_settlement_lines')
          .set({ opening: '0', loaded: '0', returned: '0', sold: '0', transferred_out: '0', adjusted: '0', expected: '0' })
          .where('id', '=', old.id)
          .execute();
      }
    }

    // Cash: the rep's box up to the count.
    const cash = { opening: 0n, collections: 0n, expenses: 0n, handedOver: 0n, other: 0n, expected: 0n };
    if (s.cash_treasury_id) {
      const box = await trx.selectFrom('treasuries').select('opening_balance_amount').where('id', '=', s.cash_treasury_id).executeTakeFirstOrThrow();
      const all = await this.treasuryMovements.list(trx, s.cash_treasury_id);
      Object.assign(
        cash,
        cashBreakdown(
          BigInt(box.opening_balance_amount),
          all.filter((m) => m.treasuryId === s.cash_treasury_id),
          periodFrom ? new Date(periodFrom).toISOString() : null,
          new Date(countAt).toISOString(),
        ),
      );
    }

    // Cheques the rep took in the period (receipts allocated to his invoices); the ticks stay.
    const cheques = await sql<{ id: string }>`
      SELECT DISTINCT p.id
        FROM payments_received p
        JOIN payment_allocations pa ON pa.payment_received_id = p.id
        JOIN sales_invoices si ON si.id = pa.sales_invoice_id
       WHERE si.sales_rep_id = ${s.sales_rep_id}
         AND p.payment_method = 'check'
         AND p.status IN ('posted', 'bounced')
         AND p.created_at <= ${countAt}
         ${periodFrom ? sql`AND p.created_at > ${periodFrom}` : sql``}
    `.execute(trx);
    const chequeIds = cheques.rows.map((r) => r.id);
    if (chequeIds.length) {
      await trx
        .insertInto('van_settlement_cheques')
        .values(chequeIds.map((paymentId) => ({ settlement_id: id, payment_received_id: paymentId })))
        .onConflict((oc) => oc.columns(['settlement_id', 'payment_received_id']).doNothing())
        .execute();
    }
    let stale = trx.deleteFrom('van_settlement_cheques').where('settlement_id', '=', id);
    if (chequeIds.length) stale = stale.where('payment_received_id', 'not in', chequeIds);
    await stale.execute();

    await trx
      .updateTable('van_settlements')
      .set({
        count_at: countAt,
        period_from: periodFrom,
        settlement_date: localIsoDate(),
        cash_opening_minor: String(cash.opening),
        cash_collections_minor: String(cash.collections),
        cash_expenses_minor: String(cash.expenses),
        cash_handed_over_minor: String(cash.handedOver),
        cash_other_minor: String(cash.other),
        cash_expected_minor: String(cash.expected),
        updated_at: new Date(),
      })
      .where('id', '=', id)
      .execute();
  }

  private async addLines(
    trx: Kysely<TenantDatabase>,
    s: { id: string; van_warehouse_id: string },
    lines: NonNullable<UpdateVanSettlementCountDto['addLines']>,
  ): Promise<void> {
    const locations = await this.locations.listByWarehouseId(trx, s.van_warehouse_id);
    const main = locations.find((l) => l.code === DEFAULT_LOCATION_CODE) ?? locations[0];
    if (!main) throw entityNotFound('WAREHOUSE_LOCATION', s.van_warehouse_id);
    for (const line of lines) {
      const product = await trx
        .selectFrom('product_variants as v')
        .innerJoin('products as p', 'p.id', 'v.product_id')
        .select(['p.name', 'p.tracking_type', 'p.item_type'])
        .where('v.id', '=', line.productVariantId)
        .executeTakeFirst();
      if (!product) throw entityNotFound('PRODUCT_VARIANT', line.productVariantId);
      if (product.item_type === 'service') {
        throw new BusinessRuleError(`"${product.name}" is a service item and has no stock.`, { code: 'STOCK_MOVEMENT.SERVICE_ITEM', params: { name: product.name } });
      }
      const lot = line.lotNumber?.trim() || null;
      if (product.tracking_type === 'none' && lot) {
        throw new BusinessRuleError(`"${product.name}" is not lot-tracked.`, { code: 'STOCK_COUNT.LOT_NOT_TRACKED', params: { name: product.name } });
      }
      if (product.tracking_type !== 'none' && !lot) {
        throw new BusinessRuleError(`"${product.name}" needs its lot.`, { code: 'STOCK_COUNT.LOT_REQUIRED', params: { name: product.name } });
      }
      const locationId = line.damaged ? await this.damagedLocation(trx, s.van_warehouse_id) : main.id;
      const exists = await trx
        .selectFrom('van_settlement_lines')
        .select('id')
        .where('settlement_id', '=', s.id)
        .where('product_variant_id', '=', line.productVariantId)
        .where('location_id', '=', locationId)
        .where(sql<boolean>`coalesce(lot_number, '') = ${lot ?? ''}`)
        .executeTakeFirst();
      if (exists) {
        await trx.updateTable('van_settlement_lines').set({ counted: String(round4(line.counted)) }).where('id', '=', exists.id).execute();
        continue;
      }
      await trx
        .insertInto('van_settlement_lines')
        .values({
          id: randomUUID(),
          settlement_id: s.id,
          product_variant_id: line.productVariantId,
          location_id: locationId,
          lot_number: lot,
          expiry_date: line.expiryDate ?? null,
          counted: String(round4(line.counted)),
          added_by_hand: true,
        })
        .execute();
    }
  }

  /** One unload transfer (main stock, or damaged into the target's damaged location), dispatched now. */
  private async unload(
    trx: Kysely<TenantDatabase>,
    s: { id: string; number: string; van_warehouse_id: string; settlement_date: string },
    targetWarehouseId: string,
    lines: LineRow[],
    quantityOf: (line: LineRow) => number,
    fromLocationId: string | null,
    toLocationId: string | null,
    actor: { schema: string; userId: string },
  ): Promise<string> {
    const byVariant = new Map<string, { quantity: number; lots: { lotNumber: string; quantity: number }[] }>();
    for (const line of lines) {
      const quantity = quantityOf(line);
      const entry = byVariant.get(line.product_variant_id) ?? { quantity: 0, lots: [] };
      entry.quantity = round4(entry.quantity + quantity);
      if (line.lot_number) entry.lots.push({ lotNumber: line.lot_number, quantity });
      byVariant.set(line.product_variant_id, entry);
    }
    const transfer = await this.transfers.create(
      trx,
      {
        fromWarehouseId: s.van_warehouse_id,
        fromLocationId,
        toWarehouseId: targetWarehouseId,
        toLocationId,
        transferDate: s.settlement_date,
        notes: `تفريغ تسوية المندوب ${s.number}`,
        lines: [...byVariant].map(([productVariantId, v]) => ({ productVariantId, quantity: v.quantity, unitOfMeasureId: null, lots: v.lots, notes: null })),
      },
      actor.userId,
    );
    await this.transfers.dispatch(trx, transfer.id, actor);
    return transfer.id;
  }

  private async damagedLocation(trx: Kysely<TenantDatabase>, warehouseId: string): Promise<string> {
    const locations = await this.locations.listByWarehouseId(trx, warehouseId);
    const existing = locations.find((location) => location.code === DAMAGED_LOCATION_CODE);
    if (existing) return existing.id;
    return (await this.locations.create(trx, { warehouseId, code: DAMAGED_LOCATION_CODE, name: DAMAGED_LOCATION_NAME })).id;
  }

  private async lockDraft(trx: Kysely<TenantDatabase>, id: string) {
    await lockRowsForUpdate(trx, 'van_settlements', [id]);
    const s = await trx.selectFrom('van_settlements').selectAll().where('id', '=', id).executeTakeFirst();
    if (!s) throw entityNotFound('VAN_SETTLEMENT', id);
    if (s.status !== 'draft') throw wrongStatus(s.number, s.status);
    return s;
  }

  private async lineRows(db: Kysely<TenantDatabase>, id: string) {
    return db
      .selectFrom('van_settlement_lines as l')
      .innerJoin('warehouse_locations as wl', 'wl.id', 'l.location_id')
      .innerJoin('product_variants as v', 'v.id', 'l.product_variant_id')
      .innerJoin('products as p', 'p.id', 'v.product_id')
      .selectAll('l')
      .select([sql<boolean>`wl.code = ${DAMAGED_LOCATION_CODE}`.as('is_damaged')])
      .where('l.settlement_id', '=', id)
      .orderBy(sql`wl.code = ${DAMAGED_LOCATION_CODE}`)
      .orderBy('p.name')
      .orderBy('l.lot_number')
      .execute();
  }

  private summaryQuery(db: Kysely<TenantDatabase>) {
    return db
      .selectFrom('van_settlements as s')
      .innerJoin('warehouses as w', 'w.id', 's.van_warehouse_id')
      .innerJoin('sales_reps as r', 'r.id', 's.sales_rep_id')
      .select([
        's.id',
        's.number',
        's.status',
        's.settlement_date',
        's.van_warehouse_id',
        'w.name as van_name',
        's.sales_rep_id',
        'r.name as rep_name',
        's.cash_expected_minor',
        's.cash_counted_minor',
        's.stock_shortage_cost_minor',
        's.stock_surplus_cost_minor',
        's.loan_minor',
        's.created_at',
      ]);
  }

  private writeEvent(trx: Kysely<TenantDatabase>, eventType: string, actor: Actor, id: string, action: string, metadata: object) {
    return this.outbox.write(trx, eventType, {
      schema: actor.schema,
      entityType: 'van_settlement',
      entityId: id,
      action,
      actorUserId: actor.userId,
      occurredAt: new Date(),
      metadata: metadata as Record<string, unknown>,
    });
  }
}

// ── helpers ─────────────────────────────────────────────────────────────────

interface RepDetails {
  name: string;
  userId: string | null;
  employeeId: string | null;
  employeeName: string | null;
  /** The rep's own box: his user's personal default treasury. */
  boxId: string | null;
}

async function repDetails(db: Kysely<TenantDatabase>, salesRepId: string): Promise<RepDetails> {
  const row = await db
    .selectFrom('sales_reps as r')
    .leftJoin('users as u', 'u.id', 'r.user_id')
    .leftJoin('employees as e', 'e.id', 'r.employee_id')
    .select(['r.name', 'r.user_id', 'r.employee_id', 'e.full_name as employee_name', 'u.default_treasury_id'])
    .where('r.id', '=', salesRepId)
    .executeTakeFirstOrThrow();
  return { name: row.name, userId: row.user_id, employeeId: row.employee_id, employeeName: row.employee_name, boxId: row.default_treasury_id };
}

/** The default cash box of the van's branch (else any of its cash boxes), never the rep's own box. */
async function suggestedHandOverBox(
  db: Kysely<TenantDatabase>,
  branchId: string | null,
  currency: string,
  repBoxId: string | null,
): Promise<string | null> {
  if (!branchId) return null;
  let q = db
    .selectFrom('treasuries')
    .select('id')
    .where('branch_id', '=', branchId)
    .where('kind', '=', 'cash')
    .where('currency', '=', currency)
    .where('is_active', '=', true);
  if (repBoxId) q = q.where('id', '<>', repBoxId);
  const row = await q.orderBy('is_default', 'desc').orderBy('created_at').executeTakeFirst();
  return row?.id ?? null;
}

async function assertHandOverBox(db: Kysely<TenantDatabase>, id: string, currency: string, repBoxId: string | null): Promise<void> {
  const box = await db.selectFrom('treasuries').select(['name', 'currency', 'is_active']).where('id', '=', id).executeTakeFirst();
  if (!box) throw entityNotFound('TREASURY', id);
  if (id === repBoxId) throw new BusinessRuleError('The cash is handed over to another box than the rep\'s own.', { code: 'VAN_SETTLEMENT.HAND_OVER_SAME_BOX' });
  if (!box.is_active) throw new BusinessRuleError(`Treasury "${box.name}" is inactive.`, { code: 'TREASURY.INACTIVE', params: { name: box.name } });
  if (box.currency !== currency) {
    throw new BusinessRuleError(`Treasury "${box.name}" is in ${box.currency}.`, { code: 'TREASURY_VOUCHER.TRANSFER_CURRENCY', params: { from: currency, to: box.currency } });
  }
}

/** Sale price per base unit (the variant's own, else the product's), minor units. */
async function salePrices(db: Kysely<TenantDatabase>, variantIds: string[]): Promise<Map<string, bigint>> {
  if (variantIds.length === 0) return new Map();
  const rows = await db
    .selectFrom('product_variants as v')
    .innerJoin('products as p', 'p.id', 'v.product_id')
    .select(['v.id', 'v.sale_price_amount as own', 'p.sale_price_amount as product'])
    .where('v.id', 'in', [...new Set(variantIds)])
    .execute();
  const out = new Map<string, bigint>();
  for (const row of rows) {
    const price = row.own ?? row.product;
    if (price !== null) out.set(row.id, BigInt(String(price).split('.')[0]!));
  }
  return out;
}

async function companyCurrency(db: Kysely<TenantDatabase>): Promise<string> {
  const row = await db.selectFrom('tenant_settings').select('currency_code').executeTakeFirst();
  return row?.currency_code ?? 'EGP';
}

function isoDay(value: string | Date | null | undefined): string | null {
  if (!value) return null;
  return typeof value === 'string' ? value.slice(0, 10) : localIsoDate(value);
}

function wrongStatus(number: string, status: string): BusinessRuleError {
  return new BusinessRuleError(`Settlement ${number} is ${status}.`, { code: 'VAN_SETTLEMENT.WRONG_STATUS', params: { number, status } });
}

/** The settlements list in SQL (gap #59); `d` = van_settlements. */
const SETTLEMENT_LIST: DocumentListSpec = {
  from: 'van_settlements d JOIN warehouses w ON w.id = d.van_warehouse_id JOIN sales_reps r ON r.id = d.sales_rep_id',
  extraColumns: 'w.name AS van_name, r.name AS rep_name',
  dateExpr: 'd.settlement_date',
  branchColumn: 'd.branch_id',
  searchColumns: ['d.number', 'w.name', 'r.name'],
  orderBy: 'd.count_at DESC, d.id DESC',
  money: {
    amount: "CASE WHEN d.status = 'voided' THEN 0 ELSE d.cash_expected_minor END",
    currency: 'd.currency',
    outstanding:
      "CASE WHEN d.status = 'voided' THEN 0 ELSE GREATEST(d.cash_expected_minor - COALESCE(d.cash_counted_minor, d.cash_expected_minor), 0) + d.stock_shortage_cost_minor END",
  },
};

function toSummary(r: {
  id: string;
  number: string;
  status: string;
  settlement_date: string;
  van_warehouse_id: string;
  van_name: string;
  sales_rep_id: string;
  rep_name: string;
  cash_expected_minor: string;
  cash_counted_minor: string | null;
  stock_shortage_cost_minor: string;
  stock_surplus_cost_minor: string;
  loan_minor: string;
  created_at: Date;
}): VanSettlementSummaryDto {
  return {
    id: r.id,
    number: r.number,
    status: r.status as VanSettlementSummaryDto['status'],
    settlementDate: r.settlement_date,
    vanWarehouseId: r.van_warehouse_id,
    vanName: r.van_name,
    salesRepId: r.sales_rep_id,
    salesRepName: r.rep_name,
    cashExpectedMinorUnits: String(r.cash_expected_minor),
    cashCountedMinorUnits: r.cash_counted_minor === null ? null : String(r.cash_counted_minor),
    stockShortageCostMinorUnits: String(r.stock_shortage_cost_minor),
    stockSurplusCostMinorUnits: String(r.stock_surplus_cost_minor),
    loanMinorUnits: String(r.loan_minor),
    createdAt: new Date(r.created_at).toISOString(),
  };
}

function toLineDto(l: LineRow): VanSettlementLineDto {
  return {
    id: l.id,
    productVariantId: l.product_variant_id,
    locationId: l.location_id,
    isDamagedLocation: Boolean(l.is_damaged),
    lotNumber: l.lot_number,
    expiryDate: isoDay(l.expiry_date),
    opening: Number(l.opening),
    loaded: Number(l.loaded),
    returned: Number(l.returned),
    sold: Number(l.sold),
    transferredOut: Number(l.transferred_out),
    adjusted: Number(l.adjusted),
    expected: Number(l.expected),
    counted: l.counted === null ? null : Number(l.counted),
    unload: Number(l.unload),
    differenceCostMinorUnits: l.difference_cost_minor === null ? null : String(l.difference_cost_minor),
    differenceChargeMinorUnits: l.difference_charge_minor === null ? null : String(l.difference_charge_minor),
    addedByHand: l.added_by_hand,
  };
}
