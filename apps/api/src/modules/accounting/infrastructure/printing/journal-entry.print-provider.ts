import { Injectable } from '@nestjs/common';
import type { Kysely } from 'kysely';
import { Money } from '@erp-platform/shared-kernel';
import type { PaperSizeDto, PrintJournalDto } from '@erp-platform/contracts';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import type { PrintDocumentBody, PrintProvider } from '../../../../shared/printing/print-provider';
import { amountTotalsDto, moneyDto } from '../../../../shared/printing/print-helpers';
import { FEATURE_KEYS } from '../../../../shared/plans/feature-catalog';
import { JournalEntriesService } from '../../application/services/journal-entries.service';
import type { JournalEntryWithLines } from '../../domain/journal-entry.entity';

const STATUS_TEXT: Record<string, string> = { draft: 'مسودة', posted: 'مرحّل', cancelled: 'ملغي' };
/** The watermark: a draft or a cancelled voucher must never pass for a posted one. */
const WATERMARK: Record<string, string> = { draft: 'مسودة', cancelled: 'ملغي' };

/** Builds the printed lines (pure — unit tested) from the entry and the names it needs. */
export function journalPrintBody(
  entry: JournalEntryWithLines,
  names: {
    accounts: ReadonlyMap<string, { code: string; name: string }>;
    costCenters: ReadonlyMap<string, { code: string; name: string }>;
    branchName?: string | null;
    reversalOfNumber?: string | null;
  },
): PrintDocumentBody {
  let totalDebit = Money.zero(entry.currency);
  let totalCredit = Money.zero(entry.currency);
  const rows: PrintJournalDto['rows'] = entry.lines.map((line) => {
    totalDebit = totalDebit.add(line.debitAmount);
    totalCredit = totalCredit.add(line.creditAmount);
    const account = names.accounts.get(line.accountId);
    const center = line.costCenterId ? names.costCenters.get(line.costCenterId) : undefined;
    const party = [line.parties?.partyName, line.parties?.treasuryName].filter(Boolean).join(' — ');
    return {
      accountCode: account?.code ?? '',
      accountName: account?.name ?? '—',
      party: party || null,
      description: line.description,
      costCenter: center ? `${center.code} — ${center.name}` : null,
      debit: line.debitAmount.isZero() ? null : moneyDto(line.debitAmount),
      credit: line.creditAmount.isZero() ? null : moneyDto(line.creditAmount),
    };
  });

  const fields = [
    { label: 'الحالة', value: STATUS_TEXT[entry.status] ?? entry.status },
    { label: 'المصدر', value: entry.source === 'auto' ? 'تلقائي من مستند' : 'يدوي' },
  ];
  if (names.branchName) fields.push({ label: 'الفرع', value: names.branchName });
  if (entry.reversalOfEntryId) fields.push({ label: 'عكس للقيد', value: names.reversalOfNumber ?? '—' });
  if (entry.description) fields.push({ label: 'البيان', value: entry.description });

  return {
    id: entry.id,
    title: 'سند قيد',
    number: entry.entryNumber,
    status: entry.status,
    statusLabel: WATERMARK[entry.status] ?? null,
    date: entry.entryDate,
    currency: entry.currency,
    party: null,
    fields,
    lines: [],
    totals: amountTotalsDto(totalDebit),
    notes: entry.notes,
    journal: { rows, totalDebit: moneyDto(totalDebit), totalCredit: moneyDto(totalCredit) },
    signatureLabels: ['المُعِد', 'المراجع', 'المعتمد'],
  };
}

/** سند قيد — a journal entry on A4: header, lines with debit / credit, totals in words, signatures. */
@Injectable()
export class JournalEntryPrintProvider implements PrintProvider {
  readonly documentType = 'journal_entry';
  readonly label = 'سند قيد';
  readonly paperSizes: PaperSizeDto[] = ['a4'];
  readonly permissions = ['accounting.manage'];
  readonly feature = FEATURE_KEYS.ACCOUNTING;

  constructor(private readonly journalEntries: JournalEntriesService) {}

  async build(db: Kysely<TenantDatabase>, id: string): Promise<PrintDocumentBody> {
    const entry = await this.journalEntries.getById(db, id);
    const accountIds = [...new Set(entry.lines.map((line) => line.accountId))];
    const costCenterIds = [...new Set(entry.lines.map((line) => line.costCenterId).filter((c): c is string => !!c))];
    const [accounts, costCenters, branch, original] = await Promise.all([
      accountIds.length
        ? db.selectFrom('chart_of_accounts').select(['id', 'code', 'name']).where('id', 'in', accountIds).execute()
        : [],
      costCenterIds.length
        ? db.selectFrom('cost_centers').select(['id', 'code', 'name']).where('id', 'in', costCenterIds).execute()
        : [],
      entry.branchId
        ? db.selectFrom('branches').select('name').where('id', '=', entry.branchId).executeTakeFirst()
        : undefined,
      entry.reversalOfEntryId
        ? db.selectFrom('journal_entries').select('entry_number').where('id', '=', entry.reversalOfEntryId).executeTakeFirst()
        : undefined,
    ]);
    return journalPrintBody(entry, {
      accounts: new Map(accounts.map((row) => [row.id, row])),
      costCenters: new Map(costCenters.map((row) => [row.id, row])),
      branchName: branch?.name ?? null,
      reversalOfNumber: original?.entry_number ?? null,
    });
  }
}
