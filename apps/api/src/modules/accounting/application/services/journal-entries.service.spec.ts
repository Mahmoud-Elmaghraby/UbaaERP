import type { Kysely } from 'kysely';
import { Money } from '@erp-platform/shared-kernel';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import type { JournalEntryRepository } from '../ports/journal-entry.repository';
import type { JournalEntryLineRepository } from '../ports/journal-entry-line.repository';
import type { JournalEntry, JournalEntryLine } from '../../domain/journal-entry.entity';
import type { ChartOfAccountsService } from './chart-of-accounts.service';
import type { AccountingPeriodsService } from './accounting-periods.service';
import type { NumberingSequencesService } from '../../../settings/application/services/numbering-sequences.service';
import type { TenantSettingsService } from '../../../settings/application/services/tenant-settings.service';
import type { AccountingSettingsService } from './accounting-settings.service';
import { BusinessRuleError } from '../errors';
import { JournalEntriesService } from './journal-entries.service';

jest.mock('./journal-line-rules', () => ({
  ...jest.requireActual('./journal-line-rules'),
  loadLineRules: jest.fn().mockResolvedValue(new Map()),
}));
jest.mock('../../../../shared/branches/branch-resolver', () => ({ mainBranchId: jest.fn().mockResolvedValue('branch-main') }));

const db = {} as Kysely<TenantDatabase>;

function entry(overrides: Partial<JournalEntry> = {}): JournalEntry {
  return {
    id: 'je-1',
    entryNumber: 'JE-0001',
    entryDate: '2026-11-01',
    currency: 'EGP',
    status: 'draft',
    source: 'manual',
    description: null,
    reversalOfEntryId: null,
    postedAt: null,
    notes: null,
    customFields: {},
    sourceReferenceType: null,
    sourceReferenceId: null,
    branchId: 'branch-main',
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function line(journalEntryId: string, debit: bigint, credit: bigint): JournalEntryLine {
  return {
    id: `${journalEntryId}-${debit}-${credit}`,
    journalEntryId,
    accountId: debit > 0n ? 'acc-debit' : 'acc-credit',
    debitAmount: Money.fromMinorUnits(debit, 'EGP'),
    creditAmount: Money.fromMinorUnits(credit, 'EGP'),
    description: null,
    lineOrder: 0,
    costCenterId: null,
    branchId: null,
    parties: { customerId: null, supplierId: null, employeeId: null, treasuryId: null },
    isReconciled: false,
    reconciledAt: null,
    createdAt: new Date(),
  };
}

function build(entries: JournalEntry[], options: { requireApproval?: boolean } = {}) {
  const byId = new Map(entries.map((e) => [e.id, e]));
  const repo = {
    findById: jest.fn(async (_db: unknown, id: string) => byId.get(id) ?? null),
    findActiveReversalOf: jest.fn().mockResolvedValue(null),
    create: jest.fn(),
    listPage: jest.fn().mockResolvedValue({ items: [], total: 0, limit: 50, offset: 0 }),
    updateStatus: jest.fn(async (_db: unknown, id: string, status: JournalEntry['status']) => {
      const current = byId.get(id)!;
      return { ...current, status, postedAt: new Date() };
    }),
  } as unknown as jest.Mocked<JournalEntryRepository>;
  const lines = {
    listByJournalEntryId: jest.fn(async (_db: unknown, id: string) => [line(id, 1000n, 0n), line(id, 0n, 1000n)]),
    createMany: jest.fn(),
  } as unknown as jest.Mocked<JournalEntryLineRepository>;
  const periods = {
    assertOpenForDate: jest.fn(async (_db: unknown, date: string) => {
      if (date < '2026-01-01') {
        throw new BusinessRuleError('closed', { code: 'ACCOUNTING_PERIOD.CLOSED', params: { date } });
      }
    }),
  } as unknown as AccountingPeriodsService;
  const accountingSettings = {
    get: jest.fn().mockResolvedValue({ requireEntryApproval: options.requireApproval ?? false, reviewAutoEntries: false }),
  } as unknown as AccountingSettingsService;
  const service = new JournalEntriesService(
    repo,
    lines,
    {} as ChartOfAccountsService,
    periods,
    {} as NumberingSequencesService,
    {} as TenantSettingsService,
    accountingSettings,
  );
  return { service, repo };
}

describe('JournalEntriesService.reverse', () => {
  it('refuses to reverse an automatic entry, like edit / cancel / delete', async () => {
    const { service, repo } = build([
      entry({ status: 'posted', source: 'auto', sourceReferenceType: 'sales_invoice', sourceReferenceId: 'inv-1' }),
    ]);
    await expect(service.reverse(db, 'je-1')).rejects.toMatchObject({ code: 'JOURNAL_ENTRY.AUTO_READ_ONLY' });
    expect(repo.create).not.toHaveBeenCalled();
  });

  it('still checks that a manual entry is posted before reversing it', async () => {
    const { service } = build([entry({ status: 'draft' })]);
    await expect(service.reverse(db, 'je-1')).rejects.toMatchObject({ code: 'JOURNAL_ENTRY.NOT_REVERSIBLE' });
  });
});

describe('JournalEntriesService.bulkPost', () => {
  it('posts each draft on its own and reports every id', async () => {
    const { service, repo } = build([
      entry({ id: 'ok-1', entryNumber: 'JE-1' }),
      entry({ id: 'posted', entryNumber: 'JE-2', status: 'posted' }),
      entry({ id: 'closed', entryNumber: 'JE-3', entryDate: '2025-06-30' }),
      entry({ id: 'ok-2', entryNumber: 'JE-4' }),
    ]);

    const outcomes = await service.bulkPost(db, ['ok-1', 'posted', 'missing', 'closed', 'ok-2', 'ok-1'], { canApprove: true });

    expect(outcomes.map((o) => [o.id, o.ok])).toEqual([
      ['ok-1', true],
      ['posted', false],
      ['missing', false],
      ['closed', false],
      ['ok-2', true],
    ]);
    const errors = Object.fromEntries(outcomes.filter((o) => !o.ok).map((o) => [o.id, !o.ok ? o.error?.code : null]));
    expect(errors).toEqual({
      posted: 'JOURNAL_ENTRY.NOT_POSTABLE',
      missing: 'JOURNAL_ENTRY.NOT_FOUND',
      closed: 'ACCOUNTING_PERIOD.CLOSED',
    });
    expect(repo.updateStatus).toHaveBeenCalledTimes(2);
  });

  it('needs the approval permission when approval is on — same as a single post', async () => {
    const { service, repo } = build([entry({ id: 'a' })], { requireApproval: true });
    const [outcome] = await service.bulkPost(db, ['a'], { canApprove: false });
    expect(outcome).toMatchObject({ id: 'a', ok: false, entryNumber: 'JE-0001' });
    expect(outcome!.ok === false && outcome!.error?.code).toBe('JOURNAL_ENTRY.APPROVAL_REQUIRED');
    expect(repo.updateStatus).not.toHaveBeenCalled();

    const [approved] = await service.bulkPost(db, ['a'], { canApprove: true });
    expect(approved!.ok).toBe(true);
  });

  it("refuses another branch's entries for a branch-limited user (no branch = the main branch)", async () => {
    const { service } = build([
      entry({ id: 'other', branchId: 'branch-2' }),
      entry({ id: 'mine', branchId: 'branch-3' }),
      entry({ id: 'legacy', branchId: null }),
    ]);
    const outcomes = await service.bulkPost(db, ['other', 'mine', 'legacy'], {
      canApprove: true,
      allowedBranchIds: ['branch-3'],
    });
    expect(outcomes.map((o) => [o.id, o.ok, o.ok ? null : o.error?.code])).toEqual([
      ['other', false, 'BRANCH.ACCESS_DENIED'],
      ['mine', true, null],
      ['legacy', false, 'BRANCH.ACCESS_DENIED'],
    ]);
  });
});

describe('JournalEntriesService.listPage', () => {
  it('answers an empty page without querying when the amount range is inverted', async () => {
    const { service, repo } = build([]);
    const page = await service.listPage(db, { minAmountMinorUnits: 500n, maxAmountMinorUnits: 100n }, { limit: 50, offset: 0 });
    expect(page).toEqual({ items: [], total: 0, limit: 50, offset: 0 });
    expect(repo.listPage).not.toHaveBeenCalled();
  });

  it('passes filters and paging through to the repository', async () => {
    const { service, repo } = build([]);
    await service.listPage(db, { status: 'draft', search: 'rent' }, { limit: 25, offset: 50 });
    expect(repo.listPage).toHaveBeenCalledWith(db, { status: 'draft', search: 'rent' }, { limit: 25, offset: 50 });
  });
});
