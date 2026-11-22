import { BusinessRuleError } from '../errors';
import {
  buildReleaseEntry,
  releaseAmortisationLine,
  runAmortisationReleases,
  type AmortisationReleaseJournal,
  type AmortisationReleaseStore,
  type DueAmortisationLine,
} from './amortisation-release';

function line(overrides: Partial<DueAmortisationLine> = {}): DueAmortisationLine {
  return {
    lineId: 'line-1',
    lineNo: 1,
    periodEnd: '2026-11-30',
    amountMinorUnits: '50000',
    scheduleId: 'sch-1',
    scheduleName: 'إيجار المخزن',
    kind: 'prepaid_expense',
    months: 12,
    balanceAccountId: 'prepaid',
    pnlAccountId: 'rent-expense',
    costCenterId: 'cc-1',
    branchId: 'br-1',
    ...overrides,
  };
}

/** In-memory store + a journal that, like createAuto, returns the same entry for the same source reference. */
function fakes(initial: Record<string, string | null> = { 'line-1': null }) {
  const lines = new Map(Object.entries(initial));
  const entriesBySource = new Map<string, string>();
  let created = 0;
  const store: AmortisationReleaseStore = {
    lockLine: async (id) => (lines.has(id) ? { journalEntryId: lines.get(id) ?? null } : undefined),
    markReleased: async (id, entryId) => {
      lines.set(id, entryId);
    },
  };
  const journal: AmortisationReleaseJournal & { created: () => number } = {
    createAuto: jest.fn(async (input) => {
      const key = `${input.sourceReferenceType}:${input.sourceReferenceId}`;
      if (!entriesBySource.has(key)) {
        created += 1;
        entriesBySource.set(key, `je-${created}`);
      }
      return { id: entriesBySource.get(key)! };
    }),
    created: () => created,
  };
  return { lines, store, journal };
}

describe('amortisation release entry', () => {
  it('prepaid: Dr expense / Cr prepaid asset, dated the month end, sourced by the line', () => {
    const entry = buildReleaseEntry(line());
    expect(entry).toMatchObject({ entryDate: '2026-11-30', sourceReferenceType: 'amortisation_schedule', sourceReferenceId: 'line-1', branchId: 'br-1' });
    expect(entry.lines).toEqual([
      expect.objectContaining({ accountId: 'rent-expense', debitAmountMinorUnits: '50000', creditAmountMinorUnits: '0', costCenterId: 'cc-1' }),
      expect.objectContaining({ accountId: 'prepaid', debitAmountMinorUnits: '0', creditAmountMinorUnits: '50000', costCenterId: 'cc-1' }),
    ]);
  });

  it('deferred: Dr deferred revenue / Cr revenue', () => {
    const entry = buildReleaseEntry(line({ kind: 'deferred_revenue', balanceAccountId: 'deferred', pnlAccountId: 'revenue' }));
    expect(entry.lines[0]).toMatchObject({ accountId: 'deferred', debitAmountMinorUnits: '50000' });
    expect(entry.lines[1]).toMatchObject({ accountId: 'revenue', creditAmountMinorUnits: '50000' });
  });
});

describe('releaseAmortisationLine (idempotent)', () => {
  it('posts once and records the entry on the line', async () => {
    const { lines, store, journal } = fakes();
    await expect(releaseAmortisationLine(store, journal, line())).resolves.toBe(true);
    expect(lines.get('line-1')).toBe('je-1');
  });

  it('does nothing on a second run for the same line', async () => {
    const { store, journal } = fakes();
    await releaseAmortisationLine(store, journal, line());
    await expect(releaseAmortisationLine(store, journal, line())).resolves.toBe(false);
    expect(journal.createAuto).toHaveBeenCalledTimes(1);
    expect(journal.created()).toBe(1);
  });

  it('reuses the existing entry when one exists for the line but was not recorded (crash between entry and mark)', async () => {
    const { lines, store, journal } = fakes();
    await journal.createAuto(buildReleaseEntry(line()));
    await releaseAmortisationLine(store, journal, line());
    expect(journal.created()).toBe(1);
    expect(lines.get('line-1')).toBe('je-1');
  });

  it('skips a line that disappeared', async () => {
    const { store, journal } = fakes({});
    await expect(releaseAmortisationLine(store, journal, line())).resolves.toBe(false);
    expect(journal.createAuto).not.toHaveBeenCalled();
  });
});

describe('runAmortisationReleases', () => {
  it('reports a closed-period month and keeps posting the others', async () => {
    const closed = new BusinessRuleError('closed', { code: 'ACCOUNTING_PERIOD.CLOSED', params: { name: 'أكتوبر', date: '2026-10-31' } });
    const due = [line({ lineId: 'a', periodEnd: '2026-10-31' }), line({ lineId: 'b', periodEnd: '2026-11-30' }), line({ lineId: 'c', scheduleId: 'sch-2' })];
    const result = await runAmortisationReleases(due, async (l) => {
      if (l.lineId === 'a') throw closed;
      return true;
    });
    expect(result.posted.map((l) => l.lineId)).toEqual(['b', 'c']);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]!.line.lineId).toBe('a');
    expect(result.failures[0]!.error).toBe(closed);
  });

  it('does not count already-released lines as posted', async () => {
    const result = await runAmortisationReleases([line()], async () => false);
    expect(result.posted).toHaveLength(0);
    expect(result.failures).toHaveLength(0);
  });
});
