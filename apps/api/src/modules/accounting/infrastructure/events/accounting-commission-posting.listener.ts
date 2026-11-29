import { Injectable, Logger } from '@nestjs/common';
import { OnOutboxEvent } from '../../../../shared/events/on-outbox-event.decorator';
import { FEATURE_KEYS } from '../../../../shared/plans/feature-catalog';
import { TenantConnectionManager } from '../../../../shared/tenancy/tenant-connection-manager';
import type { DomainEventPayload } from '../../../../shared/events/domain-event';
import { BusinessRuleError } from '../../../../shared/errors/domain-errors';
import { JournalEntriesService } from '../../application/services/journal-entries.service';
import { AccountingSettingsService } from '../../application/services/accounting-settings.service';
import { LedgerAmountService } from '../../application/services/ledger-amount.service';
import { requiredAccount, resolveTreasuryAccount } from '../../application/services/treasury-account-resolver';

/** Sales' commission events (see CommissionSheetsService — not imported, CLAUDE.md §2.6). */
interface SheetApprovedMetadata {
  number: string;
  month: string;
  date: string;
  currency: string;
  totalMinorUnits: string;
  byBranch: { branchId: string | null; amountMinorUnits: string }[];
}
interface SheetVoidedMetadata {
  number: string;
  month: string;
  voidDate: string;
  reason: string;
  totalMinorUnits: string;
}
interface PaidMetadata {
  number: string;
  sheetNumber: string;
  date: string;
  treasuryId: string;
  amount: { amountMinorUnits: string; currency: string };
}
interface PaymentVoidedMetadata {
  number: string;
  sheetNumber: string;
  voidDate: string;
  reason: string;
  amount: { amountMinorUnits: string; currency: string };
}

/**
 * Accounting side of reps' commissions (migration 0157; only while Accounting is enabled):
 *   sheet approved (sales.commission_sheet.approved)  Dr commission expense, per the base's branches
 *                                                     Cr commissions payable — on the month's last day
 *   paid from a treasury (sales.commission.paid)      Dr commissions payable / Cr the treasury's account
 *   through payroll                                    the payroll entry debits commissions payable
 *                                                     (AccountingHrPostingListener)
 * A voided sheet / payment mirrors its entry on the void date.
 */
@Injectable()
export class AccountingCommissionPostingListener {
  private readonly logger = new Logger(AccountingCommissionPostingListener.name);

  constructor(
    private readonly connections: TenantConnectionManager,
    private readonly journalEntries: JournalEntriesService,
    private readonly accountingSettings: AccountingSettingsService,
    private readonly ledgerAmounts: LedgerAmountService,
  ) {}

  @OnOutboxEvent('sales.commission_sheet.approved', { requiresFeature: FEATURE_KEYS.ACCOUNTING })
  async handleApproved(payload: DomainEventPayload): Promise<void> {
    const m = payload.metadata as unknown as SheetApprovedMetadata | undefined;
    if (!m?.totalMinorUnits || m.totalMinorUnits === '0') {
      this.logger.warn(`Commission sheet event "${payload.entityId}" has no amount — ignoring.`);
      return;
    }
    const db = this.connections.getClient(payload.schema);
    const settings = await this.accountingSettings.get(db);
    const expense = requiredAccount(settings.commissionExpenseAccountId, 'حساب عمولات المندوبين');
    const payable = requiredAccount(settings.commissionsPayableAccountId, 'حساب العمولات المستحقة');
    const ledger = async (minor: string) => BigInt((await this.ledgerAmounts.toLedger(db, { amountMinorUnits: minor, currency: m.currency }, m.date)).amountMinorUnits);
    const total = await ledger(m.totalMinorUnits);
    const parts: { branchId: string | null; amount: bigint }[] = [];
    let given = 0n;
    const branches = m.byBranch.length ? m.byBranch : [{ branchId: null, amountMinorUnits: m.totalMinorUnits }];
    for (const [index, part] of branches.entries()) {
      // Converted one by one; the last part takes the rounding so the entry balances.
      const amount = index === branches.length - 1 ? total - given : await ledger(part.amountMinorUnits);
      given += amount;
      if (amount !== 0n) parts.push({ branchId: part.branchId, amount });
    }
    await this.journalEntries.createAuto(db, {
      entryDate: m.date,
      description: `عمولات المناديب ${m.month} — ${m.number}`,
      lines: [
        ...parts.map((part) => ({
          accountId: expense,
          debitAmountMinorUnits: part.amount.toString(),
          creditAmountMinorUnits: '0',
          branchId: part.branchId,
        })),
        { accountId: payable, debitAmountMinorUnits: '0', creditAmountMinorUnits: total.toString() },
      ],
      sourceReferenceType: 'commission_sheet',
      sourceReferenceId: payload.entityId,
    });
  }

  @OnOutboxEvent('sales.commission.paid', { requiresFeature: FEATURE_KEYS.ACCOUNTING })
  async handlePaid(payload: DomainEventPayload): Promise<void> {
    const m = payload.metadata as unknown as PaidMetadata | undefined;
    if (!m?.amount) return;
    const db = this.connections.getClient(payload.schema);
    const settings = await this.accountingSettings.get(db);
    const payable = requiredAccount(settings.commissionsPayableAccountId, 'حساب العمولات المستحقة');
    const treasury = await resolveTreasuryAccount(db, settings, { treasuryId: m.treasuryId });
    const amount = (await this.ledgerAmounts.toLedger(db, m.amount, m.date)).amountMinorUnits;
    await this.journalEntries.createAuto(db, {
      entryDate: m.date,
      description: `صرف عمولات ${m.sheetNumber} — ${m.number}`,
      lines: [
        { accountId: payable, debitAmountMinorUnits: amount, creditAmountMinorUnits: '0' },
        { accountId: treasury, debitAmountMinorUnits: '0', creditAmountMinorUnits: amount },
      ],
      sourceReferenceType: 'commission_payment',
      sourceReferenceId: payload.entityId,
    });
  }

  @OnOutboxEvent('sales.commission_sheet.voided', { requiresFeature: FEATURE_KEYS.ACCOUNTING })
  handleSheetVoided(payload: DomainEventPayload): Promise<void> {
    const m = payload.metadata as unknown as SheetVoidedMetadata | undefined;
    return this.mirror(payload, 'commission_sheet', `إلغاء كشف عمولات ${m?.month ?? ''} — ${m?.number ?? ''}`, m?.voidDate, m?.reason, m?.totalMinorUnits);
  }

  @OnOutboxEvent('sales.commission.payment_voided', { requiresFeature: FEATURE_KEYS.ACCOUNTING })
  handlePaymentVoided(payload: DomainEventPayload): Promise<void> {
    const m = payload.metadata as unknown as PaymentVoidedMetadata | undefined;
    return this.mirror(payload, 'commission_payment', `إلغاء صرف عمولات ${m?.sheetNumber ?? ''} — ${m?.number ?? ''}`, m?.voidDate, m?.reason, m?.amount?.amountMinorUnits);
  }

  /** Mirrors the document's entry; with none yet while it had money, the original is still queued — retry after it. */
  private async mirror(
    payload: DomainEventPayload,
    sourceType: string,
    label: string,
    date: string | undefined,
    reason: string | undefined,
    amountMinorUnits: string | undefined,
  ): Promise<void> {
    if (!date) {
      this.logger.warn(`Commission void event "${payload.entityId}" has no date — ignoring.`);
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
}
