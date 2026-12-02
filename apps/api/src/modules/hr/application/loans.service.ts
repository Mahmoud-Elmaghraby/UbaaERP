import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { sql, type Kysely, type RawBuilder } from 'kysely';
import type {
  CreateLoanDto,
  CreatePayAdjustmentsDto,
  DisburseLoanDto,
  LoanDecisionDto,
  LoanDto,
  LoanQueryDto,
  LoanStatusDto,
  LoanSummaryDto,
  PayAdjustmentDto,
  PayAdjustmentKindDto,
  PayAdjustmentQueryDto,
  PostponeLoanDto,
  RepayLoanDto,
  LoanFromCustodyDto,
  HrVoidDto,
} from '@erp-platform/contracts';
import type { TenantDatabase } from '../../../database/tenant/kysely-client';
import { withTransaction } from '../../../database/tenant/transaction.util';
import { pageDocuments, type DocumentListSpec, type DocumentPage } from '../../../shared/list-scope/paged-documents';
import type { ListScope } from '../../../shared/list-scope/list-scope';
import { BusinessRuleError } from '../../../shared/errors/domain-errors';
import { entityNotFound } from '../../../shared/errors/entity-errors';
import { OutboxWriterService } from '../../../shared/outbox/application/services/outbox-writer.service';
import { TreasuryMovementRegistry } from '../../../shared/treasury/treasury-movements';
import { findTreasury } from '../../../shared/treasury/treasury-reader';
import { assertTreasuryAccess, type TreasuryDirection } from '../../../shared/treasury/treasury-access';
import { NumberingSequencesService } from '../../settings/application/services/numbering-sequences.service';
import { addMonths, buildSchedule, monthStart } from '../domain/loan';
import { assertDocumentDate } from '../../../shared/time/document-date-guard';
import { localIsoDate } from '../../../shared/time/local-date';
import { closeIfRepaid, settleFromRepayment, unsettle } from './loan-settlements';

export { closeIfRepaid };

export const HR_LOAN_DISBURSED = 'hr.loan.disbursed';
export const HR_LOAN_REPAID = 'hr.loan.repaid';
/** Migration 0145: a paid-out loan / a cash repayment undone (Accounting mirrors its entry). */
export const HR_LOAN_VOIDED = 'hr.loan.voided';
export const HR_LOAN_REPAYMENT_VOIDED = 'hr.loan.repayment_voided';

/** Outbox metadata of both voids. */
export interface HrLoanVoidedMetadata {
  number: string;
  loanNumber: string;
  voidDate: string;
  reason: string;
  treasuryId: string;
  amount: { amountMinorUnits: string; currency: string };
}

/** Outbox metadata of both loan money events (Accounting books them; Treasury lists them). */
export interface HrLoanMoneyEventMetadata {
  number: string;
  loanNumber: string;
  date: string;
  treasuryId: string;
  employeeName: string;
  amount: { amountMinorUnits: string; currency: string };
}

type Context = { schema: string; userId: string | null };

/**
 * Employee loans and advances (السلف) and one-off bonuses/penalties (المكافآت والجزاءات).
 * A loan is the company's money with the employee: paying it out and taking cash back move a
 * treasury in the same transaction as an outbox event (CLAUDE.md §2.7) that Accounting books
 * against the employee-advances account. Installments are deducted by the payroll run (step 6).
 */
@Injectable()
export class LoansService {
  constructor(
    private readonly numbering: NumberingSequencesService,
    private readonly outbox: OutboxWriterService,
    private readonly treasuryMovements: TreasuryMovementRegistry,
  ) {}

  async list(db: Kysely<TenantDatabase>, query: LoanQueryDto = {}): Promise<LoanSummaryDto[]> {
    let q = this.summaryQuery(db);
    if (query.status) q = q.where('l.status', '=', query.status);
    if (query.employeeId) q = q.where('l.employee_id', '=', query.employeeId);
    if (query.open === 'true') q = q.where('l.status', 'in', ['pending', 'approved', 'active']);
    // No cap (gap #59): the screen pages the list (page()); this plain list is for scripts / tests.
    const rows = await q.orderBy('l.created_at', 'desc').execute();
    return rows.map(toSummary);
  }

  /**
   * One page of the loans (gap #59): status tab with counts (plus `open` = pending / approved / active), employee,
   * department, date (paid out, else requested), search by number / employee; totals = the amount lent and what is
   * still owed (rejected / cancelled / voided loans count as 0). HR lists aren't branch-limited and there is no
   * employee self-service yet.
   */
  async page(
    db: Kysely<TenantDatabase>,
    query: LoanQueryDto,
    scope: ListScope,
    paging: { limit: number; offset: number },
  ): Promise<DocumentPage<LoanSummaryDto>> {
    const narrow: RawBuilder<boolean>[] = [];
    if (query.employeeId) narrow.push(sql<boolean>`d.employee_id = ${query.employeeId}::uuid`);
    if (query.departmentId) narrow.push(sql<boolean>`e.department_id = ${query.departmentId}::uuid`);
    const extra = query.open === 'true' ? [sql<boolean>`${sql.raw(OPEN_LOAN)}`] : [];
    const result = await pageDocuments<Parameters<typeof toSummary>[0]>(
      db,
      LOAN_LIST,
      { status: query.status, fromDate: query.fromDate, toDate: query.toDate, q: query.q, extra, narrow },
      scope,
      paging,
    );
    return { ...result, rows: result.rows.map(toSummary) };
  }

  async get(db: Kysely<TenantDatabase>, id: string): Promise<LoanDto> {
    const row = await this.summaryQuery(db)
      .leftJoin('treasuries as t', 't.id', 'l.treasury_id')
      .leftJoin('users as u', 'u.id', 'l.decided_by')
      .select(['l.reason', 'l.treasury_id', 't.name as treasury_name', 'u.full_name as decided_by_name', 'l.decision_note', 'l.void_date', 'l.void_reason'])
      .where('l.id', '=', id)
      .executeTakeFirst();
    if (!row) throw entityNotFound('HR_LOAN', id);
    const installments = await db.selectFrom('hr_loan_installments').selectAll().where('loan_id', '=', id).orderBy('sequence').execute();
    const repayments = await db
      .selectFrom('hr_loan_repayments as r')
      .innerJoin('treasuries as t', 't.id', 'r.treasury_id')
      .select(['r.id', 'r.number', 'r.repaid_on', 't.name as treasury_name', 'r.amount_minor', 'r.status', 'r.void_date', 'r.void_reason'])
      .where('r.loan_id', '=', id)
      .orderBy('r.repaid_on')
      .orderBy('r.created_at')
      .execute();
    return {
      ...toSummary(row),
      reason: row.reason,
      treasuryId: row.treasury_id,
      treasuryName: row.treasury_name,
      decidedByName: row.decided_by_name,
      decisionNote: row.decision_note,
      voidDate: row.void_date,
      voidReason: row.void_reason,
      installments: installments.map((i) => {
        const amount = BigInt(i.amount_minor);
        const paid = BigInt(i.paid_minor);
        return {
          id: i.id,
          sequence: i.sequence,
          month: i.due_month.slice(0, 7),
          amountMinorUnits: i.amount_minor,
          paidMinorUnits: i.paid_minor,
          status: paid >= amount ? ('paid' as const) : paid > 0n ? ('partly_paid' as const) : ('due' as const),
        };
      }),
      repayments: repayments.map((r) => ({
        id: r.id,
        number: r.number,
        date: r.repaid_on,
        treasuryName: r.treasury_name,
        amountMinorUnits: r.amount_minor,
        status: r.status as 'posted' | 'voided',
        voidDate: r.void_date,
        voidReason: r.void_reason,
      })),
    };
  }

  async create(db: Kysely<TenantDatabase>, input: CreateLoanDto, userId: string | null): Promise<LoanDto> {
    const employee = await db.selectFrom('employees').select(['id', 'status']).where('id', '=', input.employeeId).executeTakeFirst();
    if (!employee) throw entityNotFound('EMPLOYEE', input.employeeId);
    if (employee.status === 'terminated') throw new BusinessRuleError('The employee has left.', { code: 'EMPLOYEE.TERMINATED_READ_ONLY' });
    const amount = BigInt(input.amountMinorUnits);
    const schedule = buildSchedule(
      amount,
      input.installmentCount !== undefined ? { count: input.installmentCount } : { perInstallment: BigInt(input.installmentMinorUnits!) },
      input.firstMonth,
    );
    const currency = await companyCurrency(db);
    const id = randomUUID();
    await withTransaction(db, async (trx) => {
      const { formatted } = await this.numbering.allocateNext(trx, 'employee_loan');
      await trx
        .insertInto('hr_loans')
        .values({
          id,
          number: formatted,
          employee_id: input.employeeId,
          amount_minor: amount.toString(),
          currency,
          first_month: monthStart(input.firstMonth),
          reason: input.reason?.trim() || null,
          created_by: userId,
        })
        .execute();
      await trx
        .insertInto('hr_loan_installments')
        .values(schedule.map((s, i) => ({ id: randomUUID(), loan_id: id, sequence: i + 1, due_month: s.month, amount_minor: s.amount.toString() })))
        .execute();
    });
    return this.get(db, id);
  }

  async approve(db: Kysely<TenantDatabase>, id: string, input: LoanDecisionDto, userId: string): Promise<LoanDto> {
    const loan = await this.requireStatus(db, id, ['pending']);
    await assertNotOwn(db, loan.employee_id, userId);
    await this.decide(db, id, 'approved', input, userId);
    return this.get(db, id);
  }

  async reject(db: Kysely<TenantDatabase>, id: string, input: LoanDecisionDto, userId: string): Promise<LoanDto> {
    const loan = await this.requireStatus(db, id, ['pending']);
    await assertNotOwn(db, loan.employee_id, userId);
    await this.decide(db, id, 'rejected', input, userId);
    return this.get(db, id);
  }

  /** Only before any money moved. */
  async cancel(db: Kysely<TenantDatabase>, id: string, input: LoanDecisionDto, userId: string | null): Promise<LoanDto> {
    await this.requireStatus(db, id, ['pending', 'approved']);
    await this.decide(db, id, 'cancelled', input, userId);
    return this.get(db, id);
  }

  /** Pays the approved loan out of a treasury (a cash box can't go below zero). */
  async disburse(db: Kysely<TenantDatabase>, id: string, input: DisburseLoanDto, ctx: Context): Promise<LoanDto> {
    const loan = await this.requireStatus(db, id, ['approved']);
    const treasury = await this.usableTreasury(db, input.treasuryId, loan.currency, ctx.userId, 'withdraw');
    await withTransaction(db, async (trx) => {
      await assertDocumentDate(trx, input.date);
      await this.treasuryMovements.assertCanWithdraw(trx, treasury.id, BigInt(loan.amount_minor));
      const updated = await trx
        .updateTable('hr_loans')
        .set({ status: 'active', treasury_id: treasury.id, disbursed_on: input.date, disbursed_by: ctx.userId })
        .where('id', '=', id)
        .where('status', '=', 'approved')
        .executeTakeFirst();
      if (!updated.numUpdatedRows) throw notInStatus();
      await this.writeEvent(trx, HR_LOAN_DISBURSED, ctx, id, {
        number: loan.number,
        loanNumber: loan.number,
        date: input.date,
        treasuryId: treasury.id,
        employeeName: loan.employee_name,
        amount: { amountMinorUnits: loan.amount_minor, currency: loan.currency },
      });
    });
    return this.get(db, id);
  }

  /**
   * What a custody's holder kept (not returned, no receipts for it) becomes a loan deducted from
   * his salary: created approved and paid out of the custody in one step, so the custody balance
   * drops and employee advances rise (Dr advances / Cr custody). Needs loans.manage + approve.
   */
  async fromCustody(db: Kysely<TenantDatabase>, input: LoanFromCustodyDto, ctx: Context): Promise<LoanDto> {
    const treasury = await findTreasury(db, input.treasuryId);
    if (!treasury) throw entityNotFound('TREASURY', input.treasuryId);
    if (treasury.kind !== 'custody' || !treasury.employeeId) {
      throw new BusinessRuleError(`Treasury "${treasury.name}" is not a custody.`, { code: 'HR_LOAN.NOT_A_CUSTODY', params: { name: treasury.name } });
    }
    await assertTreasuryAccess(db, ctx.userId, treasury.id, 'withdraw');
    const employee = await db.selectFrom('employees').select(['id', 'full_name']).where('id', '=', treasury.employeeId).executeTakeFirstOrThrow();
    const currency = await companyCurrency(db);
    if (treasury.currency !== currency) {
      throw new BusinessRuleError(`Treasury "${treasury.name}" is in ${treasury.currency}.`, {
        code: 'HR_LOAN.TREASURY_CURRENCY',
        params: { name: treasury.name, currency },
      });
    }
    const id = randomUUID();
    await withTransaction(db, async (trx) => {
      await assertDocumentDate(trx, input.date);
      const locked = await trx.selectFrom('treasuries').select('opening_balance_amount').where('id', '=', treasury.id).forUpdate().executeTakeFirstOrThrow();
      const movements = await this.treasuryMovements.list(trx, treasury.id);
      const balance = movements.reduce((sum, m) => (m.date <= input.date ? sum + m.amountMinor : sum), BigInt(locked.opening_balance_amount));
      const amount = input.amountMinorUnits ? BigInt(input.amountMinorUnits) : balance;
      if (amount <= 0n || amount > balance) {
        throw new BusinessRuleError(`Custody "${treasury.name}" holds ${balance}.`, {
          code: 'HR_LOAN.CUSTODY_BALANCE',
          params: { name: treasury.name, balance: (Number(balance) / 100).toFixed(2), currency },
        });
      }
      const schedule = buildSchedule(amount, { count: input.installmentCount }, input.firstMonth);
      const { formatted } = await this.numbering.allocateNext(trx, 'employee_loan');
      await trx
        .insertInto('hr_loans')
        .values({
          id,
          number: formatted,
          employee_id: employee.id,
          amount_minor: amount.toString(),
          currency,
          first_month: monthStart(input.firstMonth),
          reason: input.reason?.trim() || `باقي عهدة "${treasury.name}"`,
          created_by: ctx.userId,
          status: 'active',
          decided_by: ctx.userId,
          decided_at: new Date(),
          treasury_id: treasury.id,
          disbursed_on: input.date,
          disbursed_by: ctx.userId,
        })
        .execute();
      await trx
        .insertInto('hr_loan_installments')
        .values(schedule.map((x, i) => ({ id: randomUUID(), loan_id: id, sequence: i + 1, due_month: x.month, amount_minor: x.amount.toString() })))
        .execute();
      await this.writeEvent(trx, HR_LOAN_DISBURSED, ctx, id, {
        number: formatted,
        loanNumber: formatted,
        date: input.date,
        treasuryId: treasury.id,
        employeeName: employee.full_name,
        amount: { amountMinorUnits: amount.toString(), currency },
      });
    });
    return this.get(db, id);
  }

  /** Cash paid back by the employee, oldest open installments first; the loan closes when nothing is left. */
  async repay(db: Kysely<TenantDatabase>, id: string, input: RepayLoanDto, ctx: Context): Promise<LoanDto> {
    const loan = await this.requireStatus(db, id, ['active']);
    const treasury = await this.usableTreasury(db, input.treasuryId, loan.currency, ctx.userId, 'deposit');
    if (input.date < loan.disbursed_on!) {
      throw new BusinessRuleError('A repayment cannot come before the loan was paid out.', { code: 'HR_LOAN.REPAY_BEFORE_DISBURSE' });
    }
    const amount = BigInt(input.amountMinorUnits);
    await withTransaction(db, async (trx) => {
      await assertDocumentDate(trx, input.date);
      // The installments are locked and paid by settleFromRepayment() (overpayment refused there).
      const repaymentId = randomUUID();
      const { formatted } = await this.numbering.allocateNext(trx, 'loan_repayment');
      await trx
        .insertInto('hr_loan_repayments')
        .values({
          id: repaymentId,
          number: formatted,
          loan_id: id,
          treasury_id: treasury.id,
          repaid_on: input.date,
          amount_minor: amount.toString(),
          currency: loan.currency,
          created_by: ctx.userId,
        })
        .execute();
      await settleFromRepayment(trx, id, repaymentId, amount);
      await this.writeEvent(trx, HR_LOAN_REPAID, ctx, repaymentId, {
        number: formatted,
        loanNumber: loan.number,
        date: input.date,
        treasuryId: treasury.id,
        employeeName: loan.employee_name,
        amount: { amountMinorUnits: amount.toString(), currency: loan.currency },
      });
    });
    return this.get(db, id);
  }

  /** Skips a month: every open installment from `month` on moves one month later. */
  async postpone(db: Kysely<TenantDatabase>, id: string, input: PostponeLoanDto): Promise<LoanDto> {
    await this.requireStatus(db, id, ['pending', 'approved', 'active']);
    const from = monthStart(input.month);
    const open = await db
      .selectFrom('hr_loan_installments')
      .select(['id', 'due_month'])
      .where('loan_id', '=', id)
      .where('due_month', '>=', from)
      .whereRef('paid_minor', '<', 'amount_minor')
      .orderBy('sequence', 'desc')
      .execute();
    if (open.length === 0) {
      throw new BusinessRuleError('Nothing is due from that month on.', { code: 'HR_LOAN.NOTHING_TO_POSTPONE' });
    }
    await withTransaction(db, async (trx) => {
      for (const i of open) await trx.updateTable('hr_loan_installments').set({ due_month: addMonths(i.due_month, 1) }).where('id', '=', i.id).execute();
    });
    return this.get(db, id);
  }

  /**
   * Gap #17: undoes the payout of a loan nothing was repaid on yet (by payroll or in cash): the money
   * goes back into the treasury (or custody) it came from on the void date, Accounting mirrors the
   * payout entry, and the loan ends 'voided'. A loan with repayments needs those undone first.
   */
  async voidLoan(db: Kysely<TenantDatabase>, id: string, input: HrVoidDto, ctx: Context): Promise<LoanDto> {
    const loan = await this.requireStatus(db, id, ['active', 'closed']);
    if (!loan.treasury_id) {
      // Migration 0159: a loan made by a van settlement is withdrawn by voiding that settlement.
      throw new BusinessRuleError('This loan comes from a van settlement — void the settlement instead.', { code: 'HR_LOAN.FROM_SETTLEMENT' });
    }
    const voidDate = input.date ?? localIsoDate();
    if (voidDate < loan.disbursed_on!) {
      throw new BusinessRuleError('The void date is before the loan was paid out.', {
        code: 'HR_LOAN.VOID_BEFORE_DISBURSE',
        params: { date: voidDate, disbursedOn: loan.disbursed_on! },
      });
    }
    await withTransaction(db, async (trx) => {
      await assertDocumentDate(trx, voidDate, { future: true });
      await trx.selectFrom('hr_loans').select('id').where('id', '=', id).forUpdate().executeTakeFirst();
      const paid = await trx
        .selectFrom('hr_loan_installments')
        .select(sql<string>`coalesce(sum(paid_minor), 0)`.as('paid'))
        .where('loan_id', '=', id)
        .executeTakeFirstOrThrow();
      if (BigInt(paid.paid) > 0n) {
        throw new BusinessRuleError('Part of this loan was already repaid — undo the repayments first.', {
          code: 'HR_LOAN.VOID_HAS_REPAYMENTS',
          params: { number: loan.number },
        });
      }
      const updated = await trx
        .updateTable('hr_loans')
        .set({ status: 'voided', void_date: voidDate, void_reason: input.reason.trim(), voided_at: new Date(), voided_by: ctx.userId })
        .where('id', '=', id)
        .where('status', 'in', ['active', 'closed'])
        .executeTakeFirst();
      if (!updated.numUpdatedRows) throw notInStatus();
      await this.writeVoidEvent(trx, HR_LOAN_VOIDED, ctx, id, {
        number: loan.number,
        loanNumber: loan.number,
        voidDate,
        reason: input.reason.trim(),
        treasuryId: loan.treasury_id!,
        amount: { amountMinorUnits: loan.amount_minor, currency: loan.currency },
      });
    });
    return this.get(db, id);
  }

  /**
   * Gap #17: undoes a cash repayment. The installments it paid reopen by exactly what it paid (the
   * settlement trace), a closed loan becomes active again, the money leaves the treasury on the void
   * date (a cash box can't go below zero) and Accounting mirrors the repayment entry.
   */
  async voidRepayment(db: Kysely<TenantDatabase>, loanId: string, repaymentId: string, input: HrVoidDto, ctx: Context): Promise<LoanDto> {
    const loan = await this.requireStatus(db, loanId, ['active', 'closed']);
    const repayment = await db.selectFrom('hr_loan_repayments').selectAll().where('id', '=', repaymentId).where('loan_id', '=', loanId).executeTakeFirst();
    if (!repayment) throw entityNotFound('HR_LOAN_REPAYMENT', repaymentId);
    if (repayment.status !== 'posted') throw notInStatus();
    const voidDate = input.date ?? localIsoDate();
    if (voidDate < repayment.repaid_on) {
      throw new BusinessRuleError('The void date is before the repayment.', {
        code: 'HR_LOAN.VOID_BEFORE_REPAYMENT',
        params: { date: voidDate, repaidOn: repayment.repaid_on },
      });
    }
    await withTransaction(db, async (trx) => {
      await assertDocumentDate(trx, voidDate, { future: true });
      await this.treasuryMovements.assertCanWithdraw(trx, repayment.treasury_id, BigInt(repayment.amount_minor));
      const updated = await trx
        .updateTable('hr_loan_repayments')
        .set({ status: 'voided', void_date: voidDate, void_reason: input.reason.trim(), voided_at: new Date(), voided_by: ctx.userId })
        .where('id', '=', repaymentId)
        .where('status', '=', 'posted')
        .executeTakeFirst();
      if (!updated.numUpdatedRows) throw notInStatus();
      await unsettle(trx, { repaymentId });
      await this.writeVoidEvent(trx, HR_LOAN_REPAYMENT_VOIDED, ctx, repaymentId, {
        number: repayment.number,
        loanNumber: loan.number,
        voidDate,
        reason: input.reason.trim(),
        treasuryId: repayment.treasury_id,
        amount: { amountMinorUnits: repayment.amount_minor, currency: repayment.currency },
      });
    });
    return this.get(db, loanId);
  }

  // ── bonuses and penalties ─────────────────────────────────────────────────

  async listAdjustments(db: Kysely<TenantDatabase>, query: PayAdjustmentQueryDto = {}): Promise<PayAdjustmentDto[]> {
    let q = db
      .selectFrom('hr_pay_adjustments as a')
      .innerJoin('employees as e', 'e.id', 'a.employee_id')
      .leftJoin('users as u', 'u.id', 'a.created_by')
      .select([
        'a.id',
        'a.employee_id',
        'e.code',
        'e.full_name',
        'a.kind',
        'a.pay_month',
        'a.amount_minor',
        'a.days',
        'a.reason',
        'a.payroll_run_id',
        'a.created_at',
        'u.full_name as created_by_name',
      ]);
    if (query.month) q = q.where('a.pay_month', '=', monthStart(query.month));
    if (query.employeeId) q = q.where('a.employee_id', '=', query.employeeId);
    if (query.kind) q = q.where('a.kind', '=', query.kind);
    // No cap (gap #59): the screen asks for one month.
    const rows = await q.orderBy('a.pay_month', 'desc').orderBy('e.code').execute();
    return rows.map((r) => ({
      id: r.id,
      employeeId: r.employee_id,
      employeeCode: r.code,
      employeeName: r.full_name,
      kind: r.kind as PayAdjustmentKindDto,
      month: r.pay_month.slice(0, 7),
      amountMinorUnits: r.amount_minor,
      days: r.days === null ? null : Number(r.days),
      reason: r.reason,
      settled: r.payroll_run_id !== null,
      createdAt: new Date(r.created_at).toISOString(),
      createdByName: r.created_by_name,
    }));
  }

  async createAdjustments(db: Kysely<TenantDatabase>, input: CreatePayAdjustmentsDto, userId: string | null): Promise<{ created: number }> {
    const ids = [...new Set(input.employeeIds)];
    const found = await db.selectFrom('employees').select(['id', 'status']).where('id', 'in', ids).execute();
    if (found.length !== ids.length) throw entityNotFound('EMPLOYEE', ids.find((x) => !found.some((f) => f.id === x)) ?? '');
    if (found.some((f) => f.status === 'terminated')) {
      throw new BusinessRuleError('One of the employees has left.', { code: 'EMPLOYEE.TERMINATED_READ_ONLY' });
    }
    // Gap #18: a month already in a posted run would never pay it — it belongs to a later month.
    const posted = await db
      .selectFrom('hr_payroll_lines as l')
      .innerJoin('hr_payroll_runs as r', 'r.id', 'l.run_id')
      .innerJoin('employees as e', 'e.id', 'l.employee_id')
      .select(['e.full_name', 'r.number'])
      .where('l.employee_id', 'in', ids)
      .where('l.pay_month', '=', monthStart(input.month))
      .where('r.status', 'in', ['posted', 'paid'])
      .executeTakeFirst();
    if (posted) {
      throw new BusinessRuleError(`${posted.full_name}'s month is already in posted payroll ${posted.number}.`, {
        code: 'HR_PAY_ADJUSTMENT.MONTH_POSTED',
        params: { name: posted.full_name, number: posted.number, month: input.month },
      });
    }
    await db
      .insertInto('hr_pay_adjustments')
      .values(
        ids.map((employeeId) => ({
          id: randomUUID(),
          employee_id: employeeId,
          kind: input.kind,
          pay_month: monthStart(input.month),
          amount_minor: input.amountMinorUnits ?? null,
          days: input.days == null ? null : String(input.days),
          reason: input.reason,
          created_by: userId,
        })),
      )
      .execute();
    return { created: ids.length };
  }

  /** Only while no payroll run has taken it. */
  async deleteAdjustment(db: Kysely<TenantDatabase>, id: string): Promise<void> {
    const row = await db.selectFrom('hr_pay_adjustments').select(['payroll_run_id', 'kind']).where('id', '=', id).executeTakeFirst();
    if (!row) throw entityNotFound('HR_PAY_ADJUSTMENT', id);
    if (row.kind === 'commission') {
      throw new BusinessRuleError('This line comes from an approved commission sheet — void the sheet instead.', { code: 'HR_PAY_ADJUSTMENT.FROM_COMMISSION' });
    }
    if (row.payroll_run_id) {
      throw new BusinessRuleError('This line is already in a payroll run.', { code: 'HR_PAY_ADJUSTMENT.SETTLED' });
    }
    await db.deleteFrom('hr_pay_adjustments').where('id', '=', id).execute();
  }

  // ── internals ─────────────────────────────────────────────────────────────

  private async requireStatus(db: Kysely<TenantDatabase>, id: string, allowed: LoanStatusDto[]) {
    const loan = await db
      .selectFrom('hr_loans as l')
      .innerJoin('employees as e', 'e.id', 'l.employee_id')
      .select(['l.id', 'l.number', 'l.employee_id', 'l.status', 'l.amount_minor', 'l.currency', 'l.disbursed_on', 'l.treasury_id', 'e.full_name as employee_name'])
      .where('l.id', '=', id)
      .executeTakeFirst();
    if (!loan) throw entityNotFound('HR_LOAN', id);
    if (!allowed.includes(loan.status as LoanStatusDto)) throw notInStatus();
    return loan;
  }

  private async usableTreasury(
    db: Kysely<TenantDatabase>,
    treasuryId: string,
    currency: string,
    userId: string | null,
    direction: TreasuryDirection,
  ) {
    const treasury = await findTreasury(db, treasuryId);
    if (!treasury) throw entityNotFound('TREASURY', treasuryId);
    await assertTreasuryAccess(db, userId, treasury.id, direction);
    if (!treasury.isActive) {
      throw new BusinessRuleError(`Treasury "${treasury.name}" is inactive.`, { code: 'TREASURY.INACTIVE', params: { name: treasury.name } });
    }
    if (treasury.currency !== currency) {
      throw new BusinessRuleError(`Treasury "${treasury.name}" is in ${treasury.currency}.`, {
        code: 'HR_LOAN.TREASURY_CURRENCY',
        params: { name: treasury.name, currency },
      });
    }
    return treasury;
  }

  private async decide(db: Kysely<TenantDatabase>, id: string, status: LoanStatusDto, input: LoanDecisionDto, userId: string | null) {
    await db
      .updateTable('hr_loans')
      .set({ status, decided_by: userId, decided_at: new Date(), decision_note: input.note?.trim() || null })
      .where('id', '=', id)
      .execute();
  }

  private writeEvent(trx: Kysely<TenantDatabase>, eventType: string, ctx: Context, entityId: string, metadata: HrLoanMoneyEventMetadata) {
    return this.outbox.write(trx, eventType, {
      schema: ctx.schema,
      entityType: eventType === HR_LOAN_DISBURSED ? 'loan' : 'loan_repayment',
      entityId,
      action: eventType === HR_LOAN_DISBURSED ? 'disbursed' : 'repaid',
      actorUserId: ctx.userId,
      occurredAt: new Date(),
      metadata: metadata as unknown as Record<string, unknown>,
    });
  }

  private writeVoidEvent(trx: Kysely<TenantDatabase>, eventType: string, ctx: Context, entityId: string, metadata: HrLoanVoidedMetadata) {
    return this.outbox.write(trx, eventType, {
      schema: ctx.schema,
      entityType: eventType === HR_LOAN_VOIDED ? 'loan' : 'loan_repayment',
      entityId,
      action: 'voided',
      actorUserId: ctx.userId,
      occurredAt: new Date(),
      metadata: metadata as unknown as Record<string, unknown>,
    });
  }

  private summaryQuery(db: Kysely<TenantDatabase>) {
    return db
      .selectFrom('hr_loans as l')
      .innerJoin('employees as e', 'e.id', 'l.employee_id')
      .select([
        'l.id',
        'l.number',
        'l.employee_id',
        'e.code as employee_code',
        'e.full_name as employee_name',
        'l.amount_minor',
        'l.currency',
        'l.first_month',
        'l.status',
        'l.disbursed_on',
        'l.created_at',
        sql<string>`(SELECT count(*) FROM hr_loan_installments i WHERE i.loan_id = l.id)`.as('installment_count'),
        sql<string>`(SELECT coalesce(sum(i.amount_minor - i.paid_minor), 0) FROM hr_loan_installments i WHERE i.loan_id = l.id)`.as('remaining'),
      ]);
  }
}

async function assertNotOwn(db: Kysely<TenantDatabase>, employeeId: string, userId: string): Promise<void> {
  const own = await db.selectFrom('employees').select('id').where('id', '=', employeeId).where('user_id', '=', userId).executeTakeFirst();
  if (own) throw new BusinessRuleError('You cannot decide your own loan.', { code: 'HR_LOAN.SELF_APPROVAL' });
}

function notInStatus(): BusinessRuleError {
  return new BusinessRuleError('The loan is not in a state that allows this.', { code: 'HR_LOAN.WRONG_STATUS' });
}

async function companyCurrency(db: Kysely<TenantDatabase>): Promise<string> {
  const row = await db.selectFrom('tenant_settings').select('currency_code').executeTakeFirst();
  return row?.currency_code ?? 'EGP';
}

const OPEN_LOAN = "d.status IN ('pending', 'approved', 'active')";
const NOT_LENT = "d.status IN ('rejected', 'cancelled', 'voided')";

/** The loans list in SQL (gap #59), the same columns as summaryQuery(). */
const LOAN_LIST: DocumentListSpec = {
  from: `hr_loans d JOIN employees e ON e.id = d.employee_id LEFT JOIN LATERAL (
      SELECT count(*)::text AS installment_count, coalesce(sum(i.amount_minor - i.paid_minor), 0) AS remaining
      FROM hr_loan_installments i WHERE i.loan_id = d.id) x ON TRUE`,
  extraColumns: 'e.code AS employee_code, e.full_name AS employee_name, x.installment_count, x.remaining::text AS remaining',
  dateExpr: 'COALESCE(d.disbursed_on, d.created_at::date)',
  branchColumn: null,
  searchColumns: ['d.number', 'e.full_name', 'e.code'],
  money: {
    amount: `CASE WHEN ${NOT_LENT} THEN 0 ELSE d.amount_minor END`,
    currency: 'd.currency',
    outstanding: `CASE WHEN ${NOT_LENT} THEN 0 ELSE x.remaining END`,
  },
  extraCounts: { open: OPEN_LOAN },
};

function toSummary(r: {
  id: string;
  number: string;
  employee_id: string;
  employee_code: string;
  employee_name: string;
  amount_minor: string;
  currency: string;
  first_month: string;
  status: string;
  disbursed_on: string | null;
  created_at: Date;
  installment_count: string;
  remaining: string;
}): LoanSummaryDto {
  return {
    id: r.id,
    number: r.number,
    employeeId: r.employee_id,
    employeeCode: r.employee_code,
    employeeName: r.employee_name,
    amountMinorUnits: r.amount_minor,
    currency: r.currency,
    installmentCount: Number(r.installment_count),
    firstMonth: r.first_month.slice(0, 7),
    // A voided loan (migration 0145) owes nothing: its money went back.
    remainingMinorUnits: r.status === 'voided' ? '0' : String(r.remaining),
    status: r.status as LoanStatusDto,
    disbursedOn: r.disbursed_on,
    createdAt: new Date(r.created_at).toISOString(),
  };
}
