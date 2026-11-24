import { Injectable } from '@nestjs/common';
import type { Kysely } from 'kysely';
import { OnOutboxEvent } from '../../../../shared/events/on-outbox-event.decorator';
import { FEATURE_KEYS } from '../../../../shared/plans/feature-catalog';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { TenantConnectionManager } from '../../../../shared/tenancy/tenant-connection-manager';
import type { DomainEventPayload } from '../../../../shared/events/domain-event';
import { localIsoDate } from '../../../../shared/time/local-date';
import { JournalEntriesService } from '../../application/services/journal-entries.service';
import { AccountingSettingsService } from '../../application/services/accounting-settings.service';
import { LedgerAmountService } from '../../application/services/ledger-amount.service';
import { BusinessRuleError } from '../../application/errors';
import { receivableAccountFor } from '../../application/services/posting-accounts';
import type { CreateJournalEntryLineInput } from '../../domain/journal-entry.entity';

type MoneyMeta = { amountMinorUnits: string; currency: string };

/** FinancialCreditNotesService.post()'s outbox metadata (sales.financial_credit_note.posted). */
export interface FinancialCreditNotePostedMetadata {
  noteNumber: string;
  noteDate: string;
  customerId: string;
  netAmount: MoneyMeta;
  vatAmount: MoneyMeta;
  tableTaxAmount: MoneyMeta;
  withholdingAmount: MoneyMeta;
  totalAmount: MoneyMeta;
  lines: { netAmount: MoneyMeta; costCenterId: string | null }[];
}

const REASON_LABEL = 'إشعار دائن مالي';

/**
 * Financial credit notes (migration 0142) — credit with no goods returned, so no COGS / stock:
 *   Dr sales returns & allowances (each line's net, on its cost centre) + output VAT + table tax
 *   Cr receivables (the customer group's account) + withholding receivable (the customer no
 *      longer withholds on what was credited).
 * A voided note gets the mirror of that entry on its void date. Financial debit notes from
 * suppliers (0143) are the purchases mirror, below.
 */
@Injectable()
export class AccountingFinancialNotePostingListener {
  constructor(
    private readonly connections: TenantConnectionManager,
    private readonly journalEntries: JournalEntriesService,
    private readonly accountingSettings: AccountingSettingsService,
    private readonly ledgerAmounts: LedgerAmountService,
  ) {}

  @OnOutboxEvent('sales.financial_credit_note.posted', { requiresFeature: FEATURE_KEYS.ACCOUNTING })
  async handlePosted(payload: DomainEventPayload): Promise<void> {
    const m = payload.metadata as unknown as FinancialCreditNotePostedMetadata | undefined;
    if (!m?.totalAmount || m.totalAmount.amountMinorUnits === '0') return;
    const db = this.connections.getClient(payload.schema);
    const settings = await this.accountingSettings.get(db);
    const allowances = required(settings.salesReturnsContraAccountId, 'مردودات ومسموحات المبيعات');
    const receivable = await receivableAccountFor(db, m.customerId, required(settings.accountsReceivableAccountId, 'حساب العملاء'));
    const date = m.noteDate ?? localIsoDate(payload.occurredAt);
    const toLedger = async (amount: MoneyMeta | undefined): Promise<bigint> =>
      amount && amount.amountMinorUnits !== '0' ? BigInt((await this.ledgerAmounts.toLedger(db, amount, date)).amountMinorUnits) : 0n;

    const lines: CreateJournalEntryLineInput[] = [];
    let debit = 0n;
    for (const line of m.lines ?? []) {
      const net = await toLedger(line.netAmount);
      if (net === 0n) continue;
      lines.push({ accountId: allowances, debitAmountMinorUnits: net.toString(), creditAmountMinorUnits: '0', costCenterId: line.costCenterId });
      debit += net;
    }
    const vat = await toLedger(m.vatAmount);
    const table = await toLedger(m.tableTaxAmount);
    const withholding = await toLedger(m.withholdingAmount);
    if (vat) lines.push({ accountId: required(settings.vatOutputAccountId, 'ضريبة القيمة المضافة — مخرجات'), debitAmountMinorUnits: vat.toString(), creditAmountMinorUnits: '0' });
    if (table) lines.push({ accountId: required(settings.tableTaxOutputAccountId, 'ضريبة الجدول — مخرجات'), debitAmountMinorUnits: table.toString(), creditAmountMinorUnits: '0' });
    debit += vat + table;
    if (withholding) {
      lines.push({ accountId: required(settings.withholdingReceivableAccountId, 'خصم وإضافة — مدين'), debitAmountMinorUnits: '0', creditAmountMinorUnits: withholding.toString() });
    }
    // The receivable takes the balance: no rounding gap when the note is in a foreign currency.
    lines.push({ accountId: receivable, debitAmountMinorUnits: '0', creditAmountMinorUnits: (debit - withholding).toString() });

    await this.journalEntries.createAuto(db, {
      entryDate: date,
      description: `${REASON_LABEL} — ${m.noteNumber}`,
      lines,
      sourceReferenceType: 'financial_credit_note',
      sourceReferenceId: payload.entityId,
    });
  }

  @OnOutboxEvent('sales.financial_credit_note.voided', { requiresFeature: FEATURE_KEYS.ACCOUNTING })
  async handleVoided(payload: DomainEventPayload): Promise<void> {
    const m = payload.metadata as { noteNumber?: string; voidDate?: string; reason?: string } | undefined;
    const db = this.connections.getClient(payload.schema);
    const reversed = await this.journalEntries.reverseAutoEntriesOf(db, payload.entityId, {
      sourceReferenceTypes: ['financial_credit_note'],
      entryDate: m?.voidDate ?? localIsoDate(payload.occurredAt),
      description: `إلغاء ${REASON_LABEL} — ${m?.noteNumber ?? ''}${m?.reason ? ` (${m.reason})` : ''}`,
    });
    if (reversed === 0) await this.assertNothingToReverse(db, 'financial_credit_notes', payload.entityId, m?.noteNumber ?? '');
  }

  /**
   * Financial debit notes (migration 0143) — the supplier credits us, no goods go back:
   *   Dr payables (total) + withholding payable (we no longer withhold on what was credited)
   *   Cr purchase allowances (each line's net, on its cost centre) + input VAT + input table tax.
   */
  @OnOutboxEvent('purchases.financial_debit_note.posted', { requiresFeature: FEATURE_KEYS.ACCOUNTING })
  async handleDebitNotePosted(payload: DomainEventPayload): Promise<void> {
    const m = payload.metadata as unknown as FinancialCreditNotePostedMetadata | undefined;
    if (!m?.totalAmount || m.totalAmount.amountMinorUnits === '0') return;
    const db = this.connections.getClient(payload.schema);
    const settings = await this.accountingSettings.get(db);
    const allowances = required(settings.purchaseAllowancesAccountId, 'مسموحات وخصومات المشتريات');
    const payable = required(settings.accountsPayableAccountId, 'حساب الموردين');
    const date = m.noteDate ?? localIsoDate(payload.occurredAt);
    const toLedger = async (amount: MoneyMeta | undefined): Promise<bigint> =>
      amount && amount.amountMinorUnits !== '0' ? BigInt((await this.ledgerAmounts.toLedger(db, amount, date)).amountMinorUnits) : 0n;

    const lines: CreateJournalEntryLineInput[] = [];
    let credit = 0n;
    for (const line of m.lines ?? []) {
      const net = await toLedger(line.netAmount);
      if (net === 0n) continue;
      lines.push({ accountId: allowances, debitAmountMinorUnits: '0', creditAmountMinorUnits: net.toString(), costCenterId: line.costCenterId });
      credit += net;
    }
    const vat = await toLedger(m.vatAmount);
    const table = await toLedger(m.tableTaxAmount);
    const withholding = await toLedger(m.withholdingAmount);
    if (vat) lines.push({ accountId: required(settings.vatInputAccountId, 'ضريبة القيمة المضافة — مدخلات'), debitAmountMinorUnits: '0', creditAmountMinorUnits: vat.toString() });
    if (table) lines.push({ accountId: required(settings.tableTaxInputAccountId, 'ضريبة الجدول — مدخلات'), debitAmountMinorUnits: '0', creditAmountMinorUnits: table.toString() });
    credit += vat + table;
    if (withholding) {
      lines.push({ accountId: required(settings.withholdingPayableAccountId, 'خصم وإضافة — دائن'), debitAmountMinorUnits: withholding.toString(), creditAmountMinorUnits: '0' });
    }
    // The payable takes the balance: no rounding gap when the note is in a foreign currency.
    lines.unshift({ accountId: payable, debitAmountMinorUnits: (credit - withholding).toString(), creditAmountMinorUnits: '0' });

    await this.journalEntries.createAuto(db, {
      entryDate: date,
      description: `إشعار مدين مالي — ${m.noteNumber}`,
      lines,
      sourceReferenceType: 'financial_debit_note',
      sourceReferenceId: payload.entityId,
    });
  }

  @OnOutboxEvent('purchases.financial_debit_note.voided', { requiresFeature: FEATURE_KEYS.ACCOUNTING })
  async handleDebitNoteVoided(payload: DomainEventPayload): Promise<void> {
    const m = payload.metadata as { noteNumber?: string; voidDate?: string; reason?: string } | undefined;
    const db = this.connections.getClient(payload.schema);
    const reversed = await this.journalEntries.reverseAutoEntriesOf(db, payload.entityId, {
      sourceReferenceTypes: ['financial_debit_note'],
      entryDate: m?.voidDate ?? localIsoDate(payload.occurredAt),
      description: `إلغاء إشعار مدين مالي — ${m?.noteNumber ?? ''}${m?.reason ? ` (${m.reason})` : ''}`,
    });
    if (reversed === 0) await this.assertNothingToReverse(db, 'financial_debit_notes', payload.entityId, m?.noteNumber ?? '');
  }

  /** No entry yet: fine for a zero note, otherwise its posting hasn't run — the outbox retries. */
  private async assertNothingToReverse(
    db: Kysely<TenantDatabase>,
    table: 'financial_credit_notes' | 'financial_debit_notes',
    id: string,
    number: string,
  ): Promise<void> {
    const row = await db.selectFrom(table).select('total_amount').where('id', '=', id).executeTakeFirst();
    if (!row || row.total_amount === '0') return;
    throw new BusinessRuleError(`The entry of ${number} is not posted yet — its void waits for it.`, {
      code: 'JOURNAL_ENTRY.VOID_BEFORE_POSTING',
      params: { number },
    });
  }
}

function required(accountId: string | null, label: string): string {
  if (!accountId) {
    throw new BusinessRuleError(`Account mapping "${label}" is not configured.`, {
      code: 'ACCOUNTING_SETTINGS.MAPPING_MISSING',
      params: { account: label },
    });
  }
  return accountId;
}
