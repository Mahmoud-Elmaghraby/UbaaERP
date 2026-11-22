import type { CreateAutoJournalEntryInput } from '../../domain/journal-entry.entity';
import { AMORTISATION_SOURCE, releaseSides, type AmortisationKind } from '../../domain/amortisation-schedule';

/** One month of an active schedule whose month end has come and that has no entry yet. */
export interface DueAmortisationLine {
  lineId: string;
  lineNo: number;
  periodEnd: string;
  amountMinorUnits: string;
  scheduleId: string;
  scheduleName: string;
  kind: AmortisationKind;
  months: number;
  balanceAccountId: string;
  pnlAccountId: string;
  costCenterId: string | null;
  branchId: string | null;
}

/** Persistence the release needs — implemented over the open transaction by the service. */
export interface AmortisationReleaseStore {
  /** Locks the line row and returns its current entry id (undefined = line gone). */
  lockLine(lineId: string): Promise<{ journalEntryId: string | null } | undefined>;
  markReleased(lineId: string, journalEntryId: string): Promise<void>;
}

export interface AmortisationReleaseJournal {
  createAuto(input: CreateAutoJournalEntryInput): Promise<{ id: string }>;
}

export function buildReleaseEntry(line: DueAmortisationLine): CreateAutoJournalEntryInput {
  const { debitAccountId, creditAccountId } = releaseSides(line.kind, line.balanceAccountId, line.pnlAccountId);
  const label = line.kind === 'prepaid_expense' ? 'استهلاك مصروف مقدم' : 'تحقق إيراد مؤجل';
  const description = `${label} — ${line.scheduleName} (${line.lineNo}/${line.months}) ${line.periodEnd.slice(0, 7)}`;
  const common = { description, costCenterId: line.costCenterId, branchId: line.branchId };
  return {
    entryDate: line.periodEnd,
    description,
    branchId: line.branchId,
    sourceReferenceType: AMORTISATION_SOURCE,
    sourceReferenceId: line.lineId,
    lines: [
      { ...common, accountId: debitAccountId, debitAmountMinorUnits: line.amountMinorUnits, creditAmountMinorUnits: '0' },
      { ...common, accountId: creditAccountId, debitAmountMinorUnits: '0', creditAmountMinorUnits: line.amountMinorUnits },
    ],
  };
}

/**
 * Releases one month. Idempotent twice over: a line that already has an
 * entry is left alone, and createAuto itself returns the existing entry for
 * the same (source type, line id) instead of making a second one.
 * Returns true when this call recorded the release.
 */
export async function releaseAmortisationLine(
  store: AmortisationReleaseStore,
  journal: AmortisationReleaseJournal,
  line: DueAmortisationLine,
): Promise<boolean> {
  const current = await store.lockLine(line.lineId);
  if (!current || current.journalEntryId) return false;
  const entry = await journal.createAuto(buildReleaseEntry(line));
  await store.markReleased(line.lineId, entry.id);
  return true;
}

export interface AmortisationRunFailure {
  line: DueAmortisationLine;
  error: unknown;
}

/**
 * Runs every due line, one at a time. A failing month (closed period, an
 * account made inactive…) is reported and skipped; the others still post.
 */
export async function runAmortisationReleases(
  lines: DueAmortisationLine[],
  releaseOne: (line: DueAmortisationLine) => Promise<boolean>,
): Promise<{ posted: DueAmortisationLine[]; failures: AmortisationRunFailure[] }> {
  const posted: DueAmortisationLine[] = [];
  const failures: AmortisationRunFailure[] = [];
  for (const line of lines) {
    try {
      if (await releaseOne(line)) posted.push(line);
    } catch (error) {
      failures.push({ line, error });
    }
  }
  return { posted, failures };
}
