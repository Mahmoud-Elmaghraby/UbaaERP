import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { sql, type Kysely, type RawBuilder } from 'kysely';
import type {
  AdjustCommissionLineDto,
  CommissionBasisDto,
  CommissionDocumentDto,
  CommissionSheetDto,
  CommissionSheetLineDto,
  CommissionSheetQueryDto,
  CommissionSheetStatusDto,
  CommissionSheetSummaryDto,
  CommissionWarningDto,
  CreateCommissionSheetDto,
  PayCommissionsDto,
  VoidCommissionDto,
} from '@erp-platform/contracts';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { withTransaction } from '../../../../database/tenant/transaction.util';
import { BusinessRuleError, isPostgresUniqueViolation } from '../../../../shared/errors/domain-errors';
import { entityNotFound } from '../../../../shared/errors/entity-errors';
import { OutboxWriterService } from '../../../../shared/outbox/application/services/outbox-writer.service';
import { TreasuryMovementRegistry } from '../../../../shared/treasury/treasury-movements';
import { findTreasury } from '../../../../shared/treasury/treasury-reader';
import { assertTreasuryAccess } from '../../../../shared/treasury/treasury-access';
import { assertDocumentDate } from '../../../../shared/time/document-date-guard';
import { localIsoDate } from '../../../../shared/time/local-date';
import { FeatureAvailabilityService } from '../../../../shared/plans/feature-availability.service';
import { FEATURE_KEYS } from '../../../../shared/plans/feature-catalog';
import { assertMappingsConfigured } from '../../../../shared/accounting-mappings/accounting-mapping-guard';
import { NumberingSequencesService } from '../../../settings/application/services/numbering-sequences.service';
import { computeCommission, splitByWeight, type CommissionPlanKind } from '../../domain/commission';
import { commissionBases } from './commission-bases';
import { pageDocuments, type DocumentListSpec, type DocumentPage } from '../../../../shared/list-scope/paged-documents';
import type { ListScope } from '../../../../shared/list-scope/list-scope';

/** Accounting books the sheet: Dr commission expense (split by the base's branches) / Cr commissions payable. */
export const SALES_COMMISSION_SHEET_APPROVED = 'sales.commission_sheet.approved';
/** Accounting mirrors the approval entry on the void date. */
export const SALES_COMMISSION_SHEET_VOIDED = 'sales.commission_sheet.voided';
/** HR turns the payroll lines into 'commission' pay adjustments (a separate event: a retry never re-posts the entry). */
export const SALES_COMMISSION_TO_PAYROLL = 'sales.commission_sheet.to_payroll';
/** HR drops the (still untaken) commission pay adjustments of a voided sheet. */
export const SALES_COMMISSION_PAYROLL_WITHDRAWN = 'sales.commission_sheet.payroll_withdrawn';
/** Treasury lines paid out: Dr commissions payable / Cr the treasury's account. */
export const SALES_COMMISSION_PAID = 'sales.commission.paid';
export const SALES_COMMISSION_PAYMENT_VOIDED = 'sales.commission.payment_voided';

export interface CommissionSheetApprovedMetadata {
  number: string;
  month: string;
  /** The month's last day — the entry date. */
  date: string;
  currency: string;
  totalMinorUnits: string;
  byBranch: { branchId: string | null; amountMinorUnits: string }[];
}
export interface CommissionSheetVoidedMetadata {
  number: string;
  month: string;
  voidDate: string;
  reason: string;
  totalMinorUnits: string;
}
export interface CommissionToPayrollMetadata {
  number: string;
  month: string;
  lines: { lineId: string; employeeId: string; repName: string; amountMinorUnits: string }[];
}
export interface CommissionPayrollWithdrawnMetadata {
  number: string;
  lineIds: string[];
}
export interface CommissionPaidMetadata {
  number: string;
  sheetNumber: string;
  date: string;
  treasuryId: string;
  amount: { amountMinorUnits: string; currency: string };
}
export interface CommissionPaymentVoidedMetadata {
  number: string;
  sheetNumber: string;
  voidDate: string;
  reason: string;
  treasuryId: string;
  amount: { amountMinorUnits: string; currency: string };
}

type Ctx = { schema: string; userId: string | null };

const COMPARED = ['base_minor', 'target_minor', 'achievement_percent', 'rate', 'computed_minor', 'employee_id', 'plan_id'] as const;

/**
 * The monthly commission sheet (كشف العمولات, migration 0157). A draft is computed from each rep's
 * plan, the month's target and the documents of the month (commission-bases.ts); hand adjustments
 * (with a reason) stay across recalculations. Approval recomputes first — anything moved and the
 * new figures are kept for review, like payroll — then books the sheet through the outbox and decides
 * how each line is settled: payroll (the rep is an active employee while HR is on) or a treasury.
 * Accounting is never called (CLAUDE.md §2.6 / §2.7).
 */
@Injectable()
export class CommissionSheetsService {
  constructor(
    private readonly numbering: NumberingSequencesService,
    private readonly outbox: OutboxWriterService,
    private readonly treasuryMovements: TreasuryMovementRegistry,
    private readonly features: FeatureAvailabilityService,
  ) {}

  async list(db: Kysely<TenantDatabase>, query: CommissionSheetQueryDto = {}): Promise<CommissionSheetSummaryDto[]> {
    let q = this.summaryQuery(db);
    if (query.year) q = q.where('s.month', '>=', `${query.year}-01-01`).where('s.month', '<=', `${query.year}-12-01`);
    if (query.status) q = q.where('s.status', '=', query.status);
    return (await q.orderBy('s.month', 'desc').orderBy('s.number', 'desc').execute()).map(toSummary);
  }

  /**
   * One page of the sheets (gap #59): status tab with counts, month range, a rep (sheets with a line for him),
   * search by number / month; totals = the commission of the whole result and what is still unsettled (voided
   * sheets count as 0). Sheets are company-wide (no branch); there is no reps' own-sheets rule.
   */
  async page(
    db: Kysely<TenantDatabase>,
    query: CommissionSheetQueryDto,
    scope: ListScope,
    paging: { limit: number; offset: number },
  ): Promise<DocumentPage<CommissionSheetSummaryDto>> {
    const narrow: RawBuilder<boolean>[] = [];
    if (query.year) narrow.push(sql<boolean>`d.month BETWEEN ${`${query.year}-01-01`}::date AND ${`${query.year}-12-01`}::date`);
    if (query.salesRepId) {
      narrow.push(sql<boolean>`EXISTS (SELECT 1 FROM commission_sheet_lines rl WHERE rl.sheet_id = d.id AND rl.sales_rep_id = ${query.salesRepId}::uuid)`);
    }
    const result = await pageDocuments<Parameters<typeof toSummary>[0]>(
      db,
      SHEET_LIST,
      { status: query.status, fromDate: query.fromDate, toDate: query.toDate, q: query.q, narrow },
      scope,
      paging,
    );
    return { ...result, rows: result.rows.map(toSummary) };
  }

  async get(db: Kysely<TenantDatabase>, id: string): Promise<CommissionSheetDto> {
    const sheet = await this.summaryQuery(db)
      .leftJoin('users as au', 'au.id', 's.approved_by')
      .select(['s.notes', 's.approved_at', 's.void_date', 's.void_reason', 'au.full_name as approved_by_name'])
      .where('s.id', '=', id)
      .executeTakeFirst();
    if (!sheet) throw entityNotFound('COMMISSION_SHEET', id);
    const lines = await db
      .selectFrom('commission_sheet_lines as l')
      .innerJoin('sales_reps as r', 'r.id', 'l.sales_rep_id')
      .leftJoin('employees as e', 'e.id', 'l.employee_id')
      .leftJoin('commission_payments as p', 'p.id', 'l.payment_id')
      .leftJoin('hr_pay_adjustments as a', 'a.commission_sheet_line_id', 'l.id')
      .leftJoin('hr_payroll_runs as pr', 'pr.id', 'a.payroll_run_id')
      .selectAll('l')
      .select(['r.code', 'r.name', 'e.full_name as employee_name', 'p.number as payment_number', 'pr.number as run_number'])
      .where('l.sheet_id', '=', id)
      .orderBy('r.name')
      .execute();
    const payments = await db
      .selectFrom('commission_payments as p')
      .innerJoin('treasuries as t', 't.id', 'p.treasury_id')
      .select(['p.id', 'p.number', 'p.paid_on', 't.name as treasury_name', 'p.amount_minor', 'p.line_ids', 'p.status', 'p.void_date', 'p.void_reason'])
      .where('p.sheet_id', '=', id)
      .orderBy('p.created_at')
      .execute();
    return {
      ...toSummary(sheet),
      notes: sheet.notes,
      approvedByName: sheet.approved_by_name,
      approvedAt: sheet.approved_at ? new Date(sheet.approved_at).toISOString() : null,
      voidDate: sheet.void_date,
      voidReason: sheet.void_reason,
      lines: lines.map(
        (l): CommissionSheetLineDto => ({
          id: l.id,
          salesRepId: l.sales_rep_id,
          salesRepCode: l.code,
          salesRepName: l.name,
          employeeId: l.employee_id,
          employeeName: l.employee_name,
          planName: l.plan_name,
          basis: l.basis as CommissionBasisDto,
          kind: l.kind as CommissionPlanKind,
          baseMinorUnits: String(l.base_minor),
          documentCount: l.document_count,
          targetMinorUnits: l.target_minor === null ? null : String(l.target_minor),
          achievementPercent: l.achievement_percent === null ? null : Number(l.achievement_percent),
          rate: Number(l.rate),
          computedMinorUnits: String(l.computed_minor),
          adjustmentMinorUnits: String(l.adjustment_minor),
          adjustmentNote: l.adjustment_note,
          commissionMinorUnits: String(l.commission_minor),
          warnings: l.warnings as CommissionWarningDto[],
          settlement: l.settlement as CommissionSheetLineDto['settlement'],
          settled: l.settlement === 'treasury' ? l.payment_id !== null : l.settlement === 'payroll' ? l.run_number !== null : false,
          settledBy: l.settlement === 'treasury' ? l.payment_number : l.settlement === 'payroll' ? l.run_number : null,
        }),
      ),
      payments: payments.map((p) => ({
        id: p.id,
        number: p.number,
        date: p.paid_on,
        treasuryName: p.treasury_name,
        amountMinorUnits: String(p.amount_minor),
        lineCount: p.line_ids.length,
        status: p.status as 'posted' | 'voided',
        voidDate: p.void_date,
        voidReason: p.void_reason,
      })),
    };
  }

  /** The documents counted in one line's base (the drill-down), recomputed from the books. */
  async lineDocuments(db: Kysely<TenantDatabase>, sheetId: string, lineId: string): Promise<CommissionDocumentDto[]> {
    const sheet = await db.selectFrom('commission_sheets').select(['month', 'currency']).where('id', '=', sheetId).executeTakeFirst();
    if (!sheet) throw entityNotFound('COMMISSION_SHEET', sheetId);
    const line = await db.selectFrom('commission_sheet_lines').select(['sales_rep_id', 'basis']).where('id', '=', lineId).where('sheet_id', '=', sheetId).executeTakeFirst();
    if (!line) throw entityNotFound('COMMISSION_SHEET_LINE', lineId);
    const bases = await commissionBases(db, {
      month: sheet.month,
      currency: sheet.currency,
      reps: [{ id: line.sales_rep_id, basis: line.basis as CommissionBasisDto }],
    });
    return bases.get(line.sales_rep_id)?.documents ?? [];
  }

  /** A draft sheet for the month: every rep on a plan. One live (non-voided) sheet per month. */
  async create(db: Kysely<TenantDatabase>, input: CreateCommissionSheetDto, userId: string | null): Promise<CommissionSheetDto> {
    const id = randomUUID();
    const month = `${input.month}-01`;
    try {
      await withTransaction(db, async (trx) => {
        const { formatted } = await this.numbering.allocateNext(trx, 'commission_sheet');
        await trx
          .insertInto('commission_sheets')
          .values({ id, number: formatted, month, currency: await companyCurrency(trx), notes: input.notes?.trim() || null, created_by: userId })
          .execute();
        const lines = await this.calculate(trx, id);
        if (lines === 0) throw new BusinessRuleError('No sales rep has a commission plan.', { code: 'COMMISSION_SHEET.NO_REPS' });
      });
    } catch (err) {
      if (isPostgresUniqueViolation(err)) {
        throw new BusinessRuleError(`There is already a commission sheet for ${input.month}.`, {
          code: 'COMMISSION_SHEET.MONTH_TAKEN',
          params: { month: input.month },
        });
      }
      throw err;
    }
    return this.get(db, id);
  }

  async recalculate(db: Kysely<TenantDatabase>, id: string): Promise<CommissionSheetDto> {
    await this.requireSheet(db, id, 'draft');
    await withTransaction(db, (trx) => this.calculate(trx, id));
    return this.get(db, id);
  }

  async adjustLine(db: Kysely<TenantDatabase>, sheetId: string, lineId: string, input: AdjustCommissionLineDto): Promise<CommissionSheetDto> {
    await this.requireSheet(db, sheetId, 'draft');
    const line = await db.selectFrom('commission_sheet_lines').select(['computed_minor']).where('id', '=', lineId).where('sheet_id', '=', sheetId).executeTakeFirst();
    if (!line) throw entityNotFound('COMMISSION_SHEET_LINE', lineId);
    const adjustment = BigInt(input.adjustmentMinorUnits);
    const total = BigInt(line.computed_minor) + adjustment;
    if (total < 0n) {
      throw new BusinessRuleError('The commission cannot go below zero.', { code: 'COMMISSION_SHEET.NEGATIVE_TOTAL' });
    }
    await db
      .updateTable('commission_sheet_lines')
      .set({
        adjustment_minor: adjustment.toString(),
        adjustment_note: adjustment === 0n ? null : input.adjustmentNote?.trim() || null,
        commission_minor: total.toString(),
      })
      .where('id', '=', lineId)
      .execute();
    return this.get(db, sheetId);
  }

  async deleteDraft(db: Kysely<TenantDatabase>, id: string): Promise<void> {
    await this.requireSheet(db, id, 'draft');
    await db.deleteFrom('commission_sheets').where('id', '=', id).where('status', '=', 'draft').execute();
  }

  /**
   * Approves the sheet as it stands, on or after the month's last day. Recomputes first: if any line
   * moved since it was calculated (a late invoice, a return, a changed target), the new figures are
   * kept and the user reviews them (COMMISSION_SHEET.STALE).
   */
  async approve(db: Kysely<TenantDatabase>, id: string, ctx: Ctx): Promise<CommissionSheetDto> {
    const sheet = await this.requireSheet(db, id, 'draft');
    const monthEnd = lastDayOf(sheet.month);
    if (localIsoDate() < monthEnd) {
      throw new BusinessRuleError('A month is approved from its last day.', { code: 'COMMISSION_SHEET.MONTH_NOT_OVER', params: { date: monthEnd } });
    }
    const accountingOn = await this.features.isEnabled(db, ctx.schema, FEATURE_KEYS.ACCOUNTING);
    if (accountingOn) {
      await assertMappingsConfigured(db, [
        { column: 'commission_expense_account_id', label: 'حساب عمولات المندوبين' },
        { column: 'commissions_payable_account_id', label: 'حساب العمولات المستحقة' },
      ]);
    }
    const changed = await withTransaction(db, async (trx) => {
      await trx.selectFrom('commission_sheets').select('id').where('id', '=', id).forUpdate().executeTakeFirst();
      const before = await trx.selectFrom('commission_sheet_lines').selectAll().where('sheet_id', '=', id).execute();
      await this.calculate(trx, id);
      const after = await trx.selectFrom('commission_sheet_lines').selectAll().where('sheet_id', '=', id).execute();
      if (before.length !== after.length) return Math.abs(before.length - after.length) || 1;
      return after.filter((l) => {
        const b = before.find((x) => x.sales_rep_id === l.sales_rep_id);
        return !b || COMPARED.some((column) => String(b[column]) !== String(l[column]));
      }).length;
    });
    if (changed > 0) throw staleSheet(changed);

    const hrOn = await this.features.isEnabled(db, ctx.schema, FEATURE_KEYS.HR);
    await withTransaction(db, async (trx) => {
      await assertDocumentDate(trx, monthEnd);
      const lines = await trx
        .selectFrom('commission_sheet_lines as l')
        .innerJoin('sales_reps as r', 'r.id', 'l.sales_rep_id')
        .leftJoin('employees as e', 'e.id', 'l.employee_id')
        .select(['l.id', 'l.employee_id', 'l.commission_minor', 'l.branch_split', 'r.name', 'e.status as employee_status'])
        .where('l.sheet_id', '=', id)
        .execute();
      const payroll: CommissionToPayrollMetadata['lines'] = [];
      const byBranch = new Map<string, bigint>();
      let total = 0n;
      for (const line of lines) {
        const amount = BigInt(line.commission_minor);
        if (amount <= 0n) continue;
        total += amount;
        const viaPayroll = hrOn && line.employee_id !== null && line.employee_status !== null && line.employee_status !== 'terminated';
        await trx
          .updateTable('commission_sheet_lines')
          .set({ settlement: viaPayroll ? 'payroll' : 'treasury' })
          .where('id', '=', line.id)
          .execute();
        if (viaPayroll) payroll.push({ lineId: line.id, employeeId: line.employee_id!, repName: line.name, amountMinorUnits: amount.toString() });
        const split = ((line.branch_split ?? []) as { branchId: string | null; baseMinor: string }[]).map((part) => ({
          branchId: part.branchId,
          weight: BigInt(part.baseMinor),
        }));
        for (const part of splitByWeight(amount, split.length ? split : [{ branchId: null, weight: 1n }])) {
          const key = part.branchId ?? '';
          byBranch.set(key, (byBranch.get(key) ?? 0n) + part.amount);
        }
      }
      const updated = await trx
        .updateTable('commission_sheets')
        .set({ status: 'approved', approved_by: ctx.userId, approved_at: new Date(), updated_at: new Date() })
        .where('id', '=', id)
        .where('status', '=', 'draft')
        .executeTakeFirst();
      if (!updated.numUpdatedRows) throw wrongStatus();
      if (total > 0n) {
        const metadata: CommissionSheetApprovedMetadata = {
          number: sheet.number,
          month: sheet.month.slice(0, 7),
          date: monthEnd,
          currency: sheet.currency,
          totalMinorUnits: total.toString(),
          byBranch: [...byBranch.entries()].map(([branchId, amount]) => ({ branchId: branchId || null, amountMinorUnits: amount.toString() })),
        };
        await this.write(trx, SALES_COMMISSION_SHEET_APPROVED, 'commission_sheet', id, 'approved', ctx, metadata);
      }
      if (payroll.length > 0) {
        const metadata: CommissionToPayrollMetadata = { number: sheet.number, month: sheet.month, lines: payroll };
        await this.write(trx, SALES_COMMISSION_TO_PAYROLL, 'commission_sheet', id, 'sent_to_payroll', ctx, metadata);
      }
    });
    return this.get(db, id);
  }

  /**
   * Voids an approved sheet nothing was settled from (void its treasury payments first; a payroll
   * run that took a commission must be reversed first). Accounting mirrors the entry on the void date
   * (default today, never before the month's last day); the month can then get a new sheet.
   */
  async void(db: Kysely<TenantDatabase>, id: string, input: VoidCommissionDto, ctx: Ctx): Promise<CommissionSheetDto> {
    const sheet = await this.requireSheet(db, id, 'approved');
    const monthEnd = lastDayOf(sheet.month);
    const voidDate = input.date ?? localIsoDate();
    if (voidDate < monthEnd) {
      throw new BusinessRuleError('The void date is before the month it voids.', { code: 'COMMISSION_SHEET.VOID_BEFORE_MONTH', params: { date: monthEnd } });
    }
    const reason = input.reason.trim();
    await withTransaction(db, async (trx) => {
      await assertDocumentDate(trx, voidDate, { future: true });
      await trx.selectFrom('commission_sheets').select('id').where('id', '=', id).forUpdate().executeTakeFirst();
      const lines = await trx.selectFrom('commission_sheet_lines').select(['id', 'settlement', 'payment_id', 'commission_minor']).where('sheet_id', '=', id).execute();
      if (lines.some((l) => l.payment_id !== null)) {
        throw new BusinessRuleError('Commissions of this sheet were paid — void the payments first.', { code: 'COMMISSION_SHEET.HAS_PAYMENTS' });
      }
      const payrollLineIds = lines.filter((l) => l.settlement === 'payroll').map((l) => l.id);
      if (payrollLineIds.length) {
        const taken = await trx
          .selectFrom('hr_pay_adjustments as a')
          .innerJoin('hr_payroll_runs as r', 'r.id', 'a.payroll_run_id')
          .select('r.number')
          .where('a.commission_sheet_line_id', 'in', payrollLineIds)
          .executeTakeFirst();
        if (taken) {
          throw new BusinessRuleError(`Payroll ${taken.number} took commissions of this sheet — reverse it first.`, {
            code: 'COMMISSION_SHEET.IN_PAYROLL',
            params: { number: taken.number },
          });
        }
      }
      const updated = await trx
        .updateTable('commission_sheets')
        .set({ status: 'voided', void_date: voidDate, void_reason: reason, voided_by: ctx.userId, voided_at: new Date(), updated_at: new Date() })
        .where('id', '=', id)
        .where('status', '=', 'approved')
        .executeTakeFirst();
      if (!updated.numUpdatedRows) throw wrongStatus();
      const total = lines.reduce((sum, l) => sum + BigInt(l.commission_minor), 0n);
      if (total > 0n) {
        const metadata: CommissionSheetVoidedMetadata = { number: sheet.number, month: sheet.month.slice(0, 7), voidDate, reason, totalMinorUnits: total.toString() };
        await this.write(trx, SALES_COMMISSION_SHEET_VOIDED, 'commission_sheet', id, 'voided', ctx, metadata);
      }
      if (payrollLineIds.length) {
        const metadata: CommissionPayrollWithdrawnMetadata = { number: sheet.number, lineIds: payrollLineIds };
        await this.write(trx, SALES_COMMISSION_PAYROLL_WITHDRAWN, 'commission_sheet', id, 'withdrawn_from_payroll', ctx, metadata);
      }
    });
    return this.get(db, id);
  }

  /** Pays the unpaid treasury lines (all, or the ones given) from one treasury. */
  async pay(db: Kysely<TenantDatabase>, id: string, input: PayCommissionsDto, ctx: Ctx): Promise<CommissionSheetDto> {
    const sheet = await this.requireSheet(db, id, 'approved');
    const treasury = await findTreasury(db, input.treasuryId);
    if (!treasury) throw entityNotFound('TREASURY', input.treasuryId);
    await assertTreasuryAccess(db, ctx.userId, treasury.id, 'withdraw');
    if (!treasury.isActive) throw new BusinessRuleError(`Treasury "${treasury.name}" is inactive.`, { code: 'TREASURY.INACTIVE', params: { name: treasury.name } });
    if (treasury.currency !== sheet.currency) {
      throw new BusinessRuleError(`Treasury "${treasury.name}" is in ${treasury.currency}.`, {
        code: 'COMMISSION_SHEET.TREASURY_CURRENCY',
        params: { name: treasury.name, currency: sheet.currency },
      });
    }
    if (input.date < lastDayOf(sheet.month)) {
      throw new BusinessRuleError('Commissions are paid from the month’s last day.', { code: 'COMMISSION_SHEET.PAY_BEFORE_MONTH_END', params: { date: lastDayOf(sheet.month) } });
    }
    await withTransaction(db, async (trx) => {
      await assertDocumentDate(trx, input.date);
      let q = trx
        .selectFrom('commission_sheet_lines')
        .select(['id', 'commission_minor'])
        .where('sheet_id', '=', id)
        .where('settlement', '=', 'treasury')
        .where('payment_id', 'is', null)
        .where('commission_minor', '>', '0')
        .forUpdate();
      if (input.lineIds) {
        if (input.lineIds.length === 0) throw nothingToPay();
        q = q.where('id', 'in', input.lineIds);
      }
      const lines = await q.execute();
      if (lines.length === 0) throw nothingToPay();
      const amount = lines.reduce((sum, l) => sum + BigInt(l.commission_minor), 0n);
      await this.treasuryMovements.assertCanWithdraw(trx, treasury.id, amount);
      const paymentId = randomUUID();
      const { formatted } = await this.numbering.allocateNext(trx, 'commission_payment');
      await trx
        .insertInto('commission_payments')
        .values({
          id: paymentId,
          number: formatted,
          sheet_id: id,
          treasury_id: treasury.id,
          paid_on: input.date,
          amount_minor: amount.toString(),
          currency: sheet.currency,
          line_ids: lines.map((l) => l.id),
          created_by: ctx.userId,
        })
        .execute();
      await trx.updateTable('commission_sheet_lines').set({ payment_id: paymentId }).where('id', 'in', lines.map((l) => l.id)).execute();
      const metadata: CommissionPaidMetadata = {
        number: formatted,
        sheetNumber: sheet.number,
        date: input.date,
        treasuryId: treasury.id,
        amount: { amountMinorUnits: amount.toString(), currency: sheet.currency },
      };
      await this.write(trx, SALES_COMMISSION_PAID, 'commission_payment', paymentId, 'paid', ctx, metadata);
    });
    return this.get(db, id);
  }

  /** Voids a commission payment: its lines are unpaid again and the money returns on the void date. */
  async voidPayment(db: Kysely<TenantDatabase>, sheetId: string, paymentId: string, input: VoidCommissionDto, ctx: Ctx): Promise<CommissionSheetDto> {
    const sheet = await db.selectFrom('commission_sheets').selectAll().where('id', '=', sheetId).executeTakeFirst();
    if (!sheet) throw entityNotFound('COMMISSION_SHEET', sheetId);
    const payment = await db.selectFrom('commission_payments').selectAll().where('id', '=', paymentId).where('sheet_id', '=', sheetId).executeTakeFirst();
    if (!payment) throw entityNotFound('COMMISSION_PAYMENT', paymentId);
    if (payment.status !== 'posted') throw wrongStatus();
    const voidDate = input.date ?? localIsoDate();
    if (voidDate < payment.paid_on) {
      throw new BusinessRuleError('The void date is before the payment.', {
        code: 'COMMISSION_PAYMENT.VOID_BEFORE_PAYMENT',
        params: { date: voidDate, paidOn: payment.paid_on },
      });
    }
    const reason = input.reason.trim();
    await withTransaction(db, async (trx) => {
      await assertDocumentDate(trx, voidDate, { future: true });
      const updated = await trx
        .updateTable('commission_payments')
        .set({ status: 'voided', void_date: voidDate, void_reason: reason, voided_at: new Date(), voided_by: ctx.userId })
        .where('id', '=', paymentId)
        .where('status', '=', 'posted')
        .executeTakeFirst();
      if (!updated.numUpdatedRows) throw wrongStatus();
      await trx.updateTable('commission_sheet_lines').set({ payment_id: null }).where('payment_id', '=', paymentId).execute();
      const metadata: CommissionPaymentVoidedMetadata = {
        number: payment.number,
        sheetNumber: sheet.number,
        voidDate,
        reason,
        treasuryId: payment.treasury_id,
        amount: { amountMinorUnits: String(payment.amount_minor), currency: payment.currency },
      };
      await this.write(trx, SALES_COMMISSION_PAYMENT_VOIDED, 'commission_payment', paymentId, 'voided', ctx, metadata);
    });
    return this.get(db, sheetId);
  }

  // ── internals ─────────────────────────────────────────────────────────────

  /**
   * (Re)computes a draft's lines from the books: one per rep on a plan (an inactive rep only when the
   * month counted something for them). Hand adjustments stay; a line whose rep left every plan goes.
   */
  private async calculate(db: Kysely<TenantDatabase>, sheetId: string): Promise<number> {
    const sheet = await db.selectFrom('commission_sheets').selectAll().where('id', '=', sheetId).executeTakeFirstOrThrow();
    const reps = await db
      .selectFrom('sales_reps as r')
      .innerJoin('commission_plans as p', 'p.id', 'r.commission_plan_id')
      .leftJoin('sales_rep_targets as t', (join) => join.onRef('t.sales_rep_id', '=', 'r.id').on('t.month', '=', sheet.month))
      .select(['r.id', 'r.is_active', 'r.employee_id', 'p.id as plan_id', 'p.name as plan_name', 'p.basis', 'p.kind', 'p.rate', 't.target_minor'])
      .execute();
    const planIds = [...new Set(reps.map((r) => r.plan_id))];
    const tiers = planIds.length ? await db.selectFrom('commission_plan_tiers').selectAll().where('plan_id', 'in', planIds).execute() : [];
    const bases = await commissionBases(db, {
      month: sheet.month,
      currency: sheet.currency,
      reps: reps.map((r) => ({ id: r.id, basis: r.basis as CommissionBasisDto })),
    });
    const existing = await db.selectFrom('commission_sheet_lines').select(['id', 'sales_rep_id', 'adjustment_minor', 'adjustment_note']).where('sheet_id', '=', sheetId).execute();
    const kept = new Set<string>();
    for (const rep of reps) {
      const base = bases.get(rep.id)!;
      if (!rep.is_active && base.documentCount === 0) continue;
      const result = computeCommission({
        kind: rep.kind as CommissionPlanKind,
        rate: rep.rate === null ? null : Number(rep.rate),
        tiers: tiers.filter((t) => t.plan_id === rep.plan_id).map((t) => ({ fromPercent: Number(t.from_percent), rate: Number(t.rate) })),
        baseMinor: base.baseMinor,
        targetMinor: rep.target_minor === null ? null : BigInt(rep.target_minor),
      });
      const previous = existing.find((l) => l.sales_rep_id === rep.id);
      // A hand cut larger than the new figure would take the line below zero: it is capped.
      let adjustment = previous ? BigInt(previous.adjustment_minor) : 0n;
      if (result.commissionMinor + adjustment < 0n) adjustment = -result.commissionMinor;
      const values = {
        employee_id: rep.employee_id,
        plan_id: rep.plan_id,
        plan_name: rep.plan_name,
        basis: rep.basis,
        kind: rep.kind,
        base_minor: base.baseMinor.toString(),
        document_count: base.documentCount,
        target_minor: rep.target_minor === null ? null : String(rep.target_minor),
        achievement_percent: result.achievementPercent === null ? null : result.achievementPercent.toFixed(2),
        rate: result.rate.toFixed(3),
        computed_minor: result.commissionMinor.toString(),
        adjustment_minor: adjustment.toString(),
        commission_minor: (result.commissionMinor + adjustment).toString(),
        branch_split: JSON.stringify([...base.byBranch.entries()].map(([branchId, amount]) => ({ branchId: branchId || null, baseMinor: amount.toString() }))),
        warnings: result.warnings,
      };
      if (previous) {
        await db.updateTable('commission_sheet_lines').set(values).where('id', '=', previous.id).execute();
        kept.add(previous.id);
      } else {
        await db.insertInto('commission_sheet_lines').values({ id: randomUUID(), sheet_id: sheetId, sales_rep_id: rep.id, ...values }).execute();
      }
    }
    const gone = existing.filter((l) => !kept.has(l.id)).map((l) => l.id);
    if (gone.length) await db.deleteFrom('commission_sheet_lines').where('id', 'in', gone).execute();
    await db.updateTable('commission_sheets').set({ updated_at: new Date() }).where('id', '=', sheetId).execute();
    const count = await db.selectFrom('commission_sheet_lines').select(sql<string>`count(*)`.as('n')).where('sheet_id', '=', sheetId).executeTakeFirstOrThrow();
    return Number(count.n);
  }

  private async write(
    trx: Kysely<TenantDatabase>,
    eventType: string,
    entityType: string,
    entityId: string,
    action: string,
    ctx: Ctx,
    metadata: object,
  ): Promise<void> {
    await this.outbox.write(trx, eventType, {
      schema: ctx.schema,
      entityType,
      entityId,
      action,
      actorUserId: ctx.userId,
      occurredAt: new Date(),
      metadata: metadata as unknown as Record<string, unknown>,
    });
  }

  private async requireSheet(db: Kysely<TenantDatabase>, id: string, status: CommissionSheetStatusDto) {
    const sheet = await db.selectFrom('commission_sheets').selectAll().where('id', '=', id).executeTakeFirst();
    if (!sheet) throw entityNotFound('COMMISSION_SHEET', id);
    if (sheet.status !== status) throw wrongStatus();
    return sheet;
  }

  private summaryQuery(db: Kysely<TenantDatabase>) {
    return db
      .selectFrom('commission_sheets as s')
      .select([
        's.id',
        's.number',
        's.month',
        's.status',
        's.currency',
        's.created_at',
        sql<string>`(SELECT count(*) FROM commission_sheet_lines l WHERE l.sheet_id = s.id)`.as('rep_count'),
        sql<string>`(SELECT coalesce(sum(l.commission_minor), 0) FROM commission_sheet_lines l WHERE l.sheet_id = s.id)`.as('total'),
        sql<string>`(
          SELECT coalesce(sum(l.commission_minor), 0) FROM commission_sheet_lines l
           WHERE l.sheet_id = s.id AND (l.payment_id IS NOT NULL OR EXISTS (
             SELECT 1 FROM hr_pay_adjustments a WHERE a.commission_sheet_line_id = l.id AND a.payroll_run_id IS NOT NULL)))`.as('settled'),
      ]);
  }
}

/** The sheets list in SQL (gap #59), with the same rep count / total / settled as summaryQuery(). */
const SHEET_LIST: DocumentListSpec = {
  from: `commission_sheets d LEFT JOIN LATERAL (
      SELECT count(*)::text AS rep_count, coalesce(sum(l.commission_minor), 0) AS total_minor,
             coalesce(sum(l.commission_minor) FILTER (WHERE l.payment_id IS NOT NULL OR EXISTS (
               SELECT 1 FROM hr_pay_adjustments a WHERE a.commission_sheet_line_id = l.id AND a.payroll_run_id IS NOT NULL)), 0) AS settled_minor
      FROM commission_sheet_lines l WHERE l.sheet_id = d.id) x ON TRUE`,
  extraColumns: 'x.rep_count, x.total_minor::text AS total, x.settled_minor::text AS settled',
  dateExpr: 'd.month',
  branchColumn: null,
  searchColumns: ['d.number', "to_char(d.month, 'YYYY-MM')"],
  orderBy: 'd.month DESC, d.number DESC',
  money: {
    amount: "CASE WHEN d.status = 'voided' THEN 0 ELSE x.total_minor END",
    currency: 'd.currency',
    outstanding: "CASE WHEN d.status = 'voided' THEN 0 ELSE x.total_minor - x.settled_minor END",
  },
};

function toSummary(r: {
  id: string;
  number: string;
  month: string;
  status: string;
  currency: string;
  created_at: Date;
  rep_count: string;
  total: string;
  settled: string;
}): CommissionSheetSummaryDto {
  return {
    id: r.id,
    number: r.number,
    month: r.month.slice(0, 7),
    status: r.status as CommissionSheetStatusDto,
    currency: r.currency,
    repCount: Number(r.rep_count),
    totalMinorUnits: String(r.total),
    settledMinorUnits: String(r.settled),
    createdAt: new Date(r.created_at).toISOString(),
  };
}

/** 'YYYY-MM-01' → the month's last day. */
export function lastDayOf(month: string): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${month.slice(0, 7)}-${String(last).padStart(2, '0')}`;
}

async function companyCurrency(db: Kysely<TenantDatabase>): Promise<string> {
  const row = await db.selectFrom('tenant_settings').select('currency_code').executeTakeFirst();
  return row?.currency_code ?? 'EGP';
}

function staleSheet(lines: number): BusinessRuleError {
  return new BusinessRuleError('The sheet changed since it was calculated — review the new figures and approve again.', {
    code: 'COMMISSION_SHEET.STALE',
    params: { lines },
  });
}

function wrongStatus(): BusinessRuleError {
  return new BusinessRuleError('The commission sheet is not in a state that allows this.', { code: 'COMMISSION_SHEET.WRONG_STATUS' });
}

function nothingToPay(): BusinessRuleError {
  return new BusinessRuleError('Nothing left to pay from a treasury.', { code: 'COMMISSION_SHEET.NOTHING_TO_PAY' });
}
