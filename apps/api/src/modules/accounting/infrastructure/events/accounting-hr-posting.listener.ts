import { Injectable, Logger } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { OnOutboxEvent } from '../../../../shared/events/on-outbox-event.decorator';
import { FEATURE_KEYS } from '../../../../shared/plans/feature-catalog';
import { TenantConnectionManager } from '../../../../shared/tenancy/tenant-connection-manager';
import type { DomainEventPayload } from '../../../../shared/events/domain-event';
import { JournalEntriesService } from '../../application/services/journal-entries.service';
import { AccountingSettingsService } from '../../application/services/accounting-settings.service';
import { LedgerAmountService } from '../../application/services/ledger-amount.service';
import { requiredAccount, resolveTreasuryAccount } from '../../application/services/treasury-account-resolver';
import { BusinessRuleError } from '../../../../shared/errors/domain-errors';

/** HR's loan money events (see LoansService in the HR module — not imported, CLAUDE.md §2.6). */
interface LoanMoneyMetadata {
  number: string;
  loanNumber: string;
  date: string;
  treasuryId: string;
  employeeName: string;
  amount: { amountMinorUnits: string; currency: string };
}

/** HR's payroll events (see PayrollService). */
interface PayrollPostedMetadata {
  number: string;
  month: string;
  date: string;
  currency: string;
  expenseMinorUnits: string;
  loanMinorUnits: string;
  netMinorUnits: string;
  /** Migration 0157: sales commissions in the run (absent on older events). */
  commissionMinorUnits?: string;
  /** Migration 0139: deductions owed to third parties, per liability account (absent on older events). */
  liabilities?: { accountId: string; amountMinorUnits: string }[];
}

/** Gap #17 voids (see LoansService / PayrollService). */
interface HrVoidMetadata {
  number: string;
  loanNumber?: string;
  runNumber?: string;
  voidDate: string;
  reason: string;
  treasuryId: string;
  amount: { amountMinorUnits: string; currency: string };
}
interface PayrollReversedMetadata {
  number: string;
  month: string;
  reversalDate: string;
  reason: string;
  expenseMinorUnits: string;
}
interface PayrollPaidMetadata {
  number: string;
  runNumber: string;
  date: string;
  treasuryId: string;
  amount: { amountMinorUnits: string; currency: string };
}

/**
 * Accounting side of HR (only while Accounting is enabled). A loan is the company's money with the
 * employee, an asset:
 *   paid out (hr.loan.disbursed)   Dr employee advances (117) / Cr the treasury's account
 *   paid back (hr.loan.repaid)     Dr the treasury's account  / Cr employee advances
 *   payroll posted (hr.payroll.posted)  Dr salaries expense (net + installments + liability deductions)
 *                                        Cr employee advances (installments) / Cr salaries payable (net)
 *                                        Cr each deduction's liability account (social insurance, tax…)
 *   salaries paid (hr.payroll.paid)      Dr salaries payable / Cr the treasury's account
 * Gap #17 (migration 0145): a voided loan payout / cash repayment / salary payment and a reversed
 * run mirror their original entry on the void / reversal date (JournalEntriesService.reverseAutoEntriesOf).
 */
@Injectable()
export class AccountingHrPostingListener {
  private readonly logger = new Logger(AccountingHrPostingListener.name);

  constructor(
    private readonly connections: TenantConnectionManager,
    private readonly journalEntries: JournalEntriesService,
    private readonly accountingSettings: AccountingSettingsService,
    private readonly ledgerAmounts: LedgerAmountService,
  ) {}

  @OnOutboxEvent('hr.loan.disbursed', { requiresFeature: FEATURE_KEYS.ACCOUNTING })
  async handleDisbursed(payload: DomainEventPayload): Promise<void> {
    await this.post(payload, 'out');
  }

  @OnOutboxEvent('hr.loan.repaid', { requiresFeature: FEATURE_KEYS.ACCOUNTING })
  async handleRepaid(payload: DomainEventPayload): Promise<void> {
    await this.post(payload, 'in');
  }

  @OnOutboxEvent('hr.payroll.posted', { requiresFeature: FEATURE_KEYS.ACCOUNTING })
  async handlePayrollPosted(payload: DomainEventPayload): Promise<void> {
    const m = payload.metadata as unknown as PayrollPostedMetadata | undefined;
    if (!m?.expenseMinorUnits) {
      this.logger.warn(`Payroll event "${payload.entityId}" has no amounts — ignoring.`);
      return;
    }
    const db = this.connections.getClient(payload.schema);
    const settings = await this.accountingSettings.get(db);
    const ledger = async (minor: string) => (await this.ledgerAmounts.toLedger(db, { amountMinorUnits: minor, currency: m.currency }, m.date)).amountMinorUnits;
    const loan = await ledger(m.loanMinorUnits);
    const net = await ledger(m.netMinorUnits);
    const liabilities: { accountId: string; amount: string }[] = [];
    for (const item of m.liabilities ?? []) {
      const amount = await ledger(item.amountMinorUnits);
      if (amount !== '0') liabilities.push({ accountId: item.accountId, amount });
    }
    const total = liabilities.reduce((sum, item) => sum + BigInt(item.amount), BigInt(loan) + BigInt(net));
    if (total === 0n) return;
    // Migration 0157: the commission sheet already took the commissions' expense; here they clear the payable.
    const commission = BigInt(await ledger(m.commissionMinorUnits ?? '0'));
    const expense = total - commission;
    const expenseAccountId = requiredAccount(settings.salariesExpenseAccountId, 'حساب الرواتب والأجور');
    const lines = [
      ...(expense === 0n ? [] : await this.expenseByBranch(db, payload.entityId, expense)).map((part) => ({
        accountId: expenseAccountId,
        debitAmountMinorUnits: part.amount > 0n ? part.amount.toString() : '0',
        creditAmountMinorUnits: part.amount < 0n ? (-part.amount).toString() : '0',
        branchId: part.branchId,
      })),
      ...(commission > 0n
        ? [{ accountId: requiredAccount(settings.commissionsPayableAccountId, 'حساب العمولات المستحقة'), debitAmountMinorUnits: commission.toString(), creditAmountMinorUnits: '0' }]
        : []),
      ...(loan !== '0'
        ? [{ accountId: requiredAccount(settings.employeeAdvancesAccountId, 'حساب عهد وسلف الموظفين'), debitAmountMinorUnits: '0', creditAmountMinorUnits: loan }]
        : []),
      ...(net !== '0'
        ? [{ accountId: requiredAccount(settings.salariesPayableAccountId, 'حساب الرواتب المستحقة'), debitAmountMinorUnits: '0', creditAmountMinorUnits: net }]
        : []),
      ...liabilities.map((item) => ({ accountId: item.accountId, debitAmountMinorUnits: '0', creditAmountMinorUnits: item.amount })),
    ];
    await this.journalEntries.createAuto(db, {
      entryDate: m.date,
      description: `مسير رواتب ${m.month} — ${m.number}`,
      lines,
      sourceReferenceType: 'hr_payroll',
      sourceReferenceId: payload.entityId,
    });
  }

  @OnOutboxEvent('hr.payroll.paid', { requiresFeature: FEATURE_KEYS.ACCOUNTING })
  async handlePayrollPaid(payload: DomainEventPayload): Promise<void> {
    const m = payload.metadata as unknown as PayrollPaidMetadata | undefined;
    if (!m?.amount) return;
    const db = this.connections.getClient(payload.schema);
    const settings = await this.accountingSettings.get(db);
    const payable = requiredAccount(settings.salariesPayableAccountId, 'حساب الرواتب المستحقة');
    const treasury = await resolveTreasuryAccount(db, settings, { treasuryId: m.treasuryId });
    const amount = (await this.ledgerAmounts.toLedger(db, m.amount, m.date)).amountMinorUnits;
    await this.journalEntries.createAuto(db, {
      entryDate: m.date,
      description: `صرف مرتبات ${m.runNumber} — ${m.number}`,
      lines: [
        { accountId: payable, debitAmountMinorUnits: amount, creditAmountMinorUnits: '0' },
        { accountId: treasury, debitAmountMinorUnits: '0', creditAmountMinorUnits: amount },
      ],
      sourceReferenceType: 'hr_payroll_payment',
      sourceReferenceId: payload.entityId,
    });
  }

  @OnOutboxEvent('hr.loan.voided', { requiresFeature: FEATURE_KEYS.ACCOUNTING })
  handleLoanVoided(payload: DomainEventPayload): Promise<void> {
    const m = payload.metadata as unknown as HrVoidMetadata | undefined;
    return this.mirror(payload, 'hr_loan', `إلغاء صرف سلفة ${m?.loanNumber ?? ''}`, m?.voidDate, m?.reason, m?.amount?.amountMinorUnits);
  }

  @OnOutboxEvent('hr.loan.repayment_voided', { requiresFeature: FEATURE_KEYS.ACCOUNTING })
  handleRepaymentVoided(payload: DomainEventPayload): Promise<void> {
    const m = payload.metadata as unknown as HrVoidMetadata | undefined;
    return this.mirror(payload, 'hr_loan_repayment', `إلغاء سداد سلفة ${m?.loanNumber ?? ''} — ${m?.number ?? ''}`, m?.voidDate, m?.reason, m?.amount?.amountMinorUnits);
  }

  @OnOutboxEvent('hr.payroll.payment_voided', { requiresFeature: FEATURE_KEYS.ACCOUNTING })
  handlePayrollPaymentVoided(payload: DomainEventPayload): Promise<void> {
    const m = payload.metadata as unknown as HrVoidMetadata | undefined;
    return this.mirror(payload, 'hr_payroll_payment', `إلغاء صرف مرتبات ${m?.runNumber ?? ''} — ${m?.number ?? ''}`, m?.voidDate, m?.reason, m?.amount?.amountMinorUnits);
  }

  @OnOutboxEvent('hr.payroll.reversed', { requiresFeature: FEATURE_KEYS.ACCOUNTING })
  handlePayrollReversed(payload: DomainEventPayload): Promise<void> {
    const m = payload.metadata as unknown as PayrollReversedMetadata | undefined;
    return this.mirror(payload, 'hr_payroll', `عكس مسير رواتب ${m?.month ?? ''} — ${m?.number ?? ''}`, m?.reversalDate, m?.reason, m?.expenseMinorUnits);
  }

  /**
   * Mirrors the document's entry. No entry yet while the document had money → the original is still
   * in the outbox (or awaiting approval): throw so this retries after it.
   */
  private async mirror(
    payload: DomainEventPayload,
    sourceType: string,
    label: string,
    date: string | undefined,
    reason: string | undefined,
    amountMinorUnits: string | undefined,
  ): Promise<void> {
    if (!date) {
      this.logger.warn(`HR void event "${payload.entityId}" has no date — ignoring.`);
      return;
    }
    const db = this.connections.getClient(payload.schema);
    const reversed = await this.journalEntries.reverseAutoEntriesOf(db, payload.entityId, {
      sourceReferenceTypes: [sourceType],
      entryDate: date,
      description: reason ? `${label} (${reason})` : label,
    });
    if (reversed === 0 && amountMinorUnits && amountMinorUnits !== '0') {
      throw new BusinessRuleError(`The entry of ${label} is not posted yet — its reversal waits for it.`, {
        code: 'JOURNAL_ENTRY.VOID_BEFORE_POSTING',
        params: { number: label },
      });
    }
  }

  /**
   * The salary cost split by each employee's branch (migration 0130), so a branch's P&L carries
   * its own staff. The ledger total is shared in proportion to the run's expense per branch; the
   * last share takes the rounding. Employees with no branch, or a run with no lines, stay on the
   * entry's own branch (branchId null → the header's).
   */
  private async expenseByBranch(
    db: Kysely<TenantDatabase>,
    runId: string,
    total: bigint,
  ): Promise<{ branchId: string | null; amount: bigint }[]> {
    const rows = await db
      .selectFrom('hr_payroll_lines as l')
      .innerJoin('employees as e', 'e.id', 'l.employee_id')
      .select(['e.branch_id', sql<string>`SUM(l.expense_minor - l.commission_minor)`.as('expense')])
      .where('l.run_id', '=', runId)
      .groupBy('e.branch_id')
      .execute();
    const parts = rows
      .map((row) => ({ branchId: row.branch_id, weight: BigInt(String(row.expense).split('.')[0]!) }))
      .filter((row) => row.weight > 0n);
    if (total < 0n) return [{ branchId: parts[0]?.branchId ?? null, amount: total }];
    const weightTotal = parts.reduce((sum, part) => sum + part.weight, 0n);
    if (parts.length <= 1 || weightTotal === 0n) return [{ branchId: parts[0]?.branchId ?? null, amount: total }];
    let given = 0n;
    return parts.map((part, index) => {
      const amount = index === parts.length - 1 ? total - given : (total * part.weight) / weightTotal;
      given += amount;
      return { branchId: part.branchId, amount };
    });
  }

  private async post(payload: DomainEventPayload, direction: 'out' | 'in'): Promise<void> {
    const m = payload.metadata as unknown as LoanMoneyMetadata | undefined;
    if (!m?.amount) {
      this.logger.warn(`HR loan event "${payload.entityId}" has no amount — ignoring.`);
      return;
    }
    const db = this.connections.getClient(payload.schema);
    const settings = await this.accountingSettings.get(db);
    const advances = requiredAccount(settings.employeeAdvancesAccountId, 'حساب عهد وسلف الموظفين');
    const treasury = await resolveTreasuryAccount(db, settings, { treasuryId: m.treasuryId });
    const amount = (await this.ledgerAmounts.toLedger(db, m.amount, m.date)).amountMinorUnits;
    const [debit, credit] = direction === 'out' ? [advances, treasury] : [treasury, advances];
    await this.journalEntries.createAuto(db, {
      entryDate: m.date,
      description: `${direction === 'out' ? 'صرف سلفة' : 'سداد سلفة'} ${m.loanNumber} — ${m.employeeName}`,
      lines: [
        { accountId: debit, debitAmountMinorUnits: amount, creditAmountMinorUnits: '0' },
        { accountId: credit, debitAmountMinorUnits: '0', creditAmountMinorUnits: amount },
      ],
      sourceReferenceType: direction === 'out' ? 'hr_loan' : 'hr_loan_repayment',
      sourceReferenceId: payload.entityId,
    });
  }
}
