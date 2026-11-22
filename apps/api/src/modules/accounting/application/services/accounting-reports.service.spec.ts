import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import type { ChartOfAccountRepository } from '../ports/chart-of-account.repository';
import type { AccountMoneyTotals, JournalEntryLineRepository, PostedLedgerLine } from '../ports/journal-entry-line.repository';
import type { AccountingPeriodRepository } from '../ports/accounting-period.repository';
import type { FiscalYearRepository } from '../ports/fiscal-year.repository';
import type { AccountingSettingsRepository } from '../ports/accounting-settings.repository';
import type { BankAccountRepository } from '../ports/bank-account.repository';
import type { TenantSettingsService } from '../../../settings/application/services/tenant-settings.service';
import type { LedgerAmountService } from './ledger-amount.service';
import { AccountingReportsService } from './accounting-reports.service';
import { YEAR_END_CLOSING_SOURCE } from '../../domain/journal-entry.entity';

// Answers the product-category COGS lookup with no category accounts.
const emptyQuery = { select: () => emptyQuery, where: () => emptyQuery, execute: async () => [] };
const db = { selectFrom: () => emptyQuery } as unknown as Kysely<TenantDatabase>;

type Type = 'asset' | 'liability' | 'equity' | 'revenue' | 'expense';
const acc = (id: string, parentId: string | null, isGroup: boolean, accountType: Type, isCostOfSales = false) => ({
  id,
  code: id,
  name: `name-${id}`,
  accountType,
  normalBalance: accountType === 'asset' || accountType === 'expense' ? 'debit' : 'credit',
  parentId,
  isGroup,
  isSystem: !parentId,
  isActive: true,
  isCostOfSales,
  notes: null,
  customFields: {},
  createdAt: new Date(),
  updatedAt: new Date(),
});

const ACCOUNTS = [
  acc('1', null, true, 'asset'),
  acc('11', '1', true, 'asset'),
  acc('111', '11', false, 'asset'), // cash
  acc('112', '11', false, 'asset'), // bank
  acc('2', null, true, 'liability'),
  acc('21', '2', false, 'liability'),
  acc('4', null, true, 'revenue'),
  acc('41', '4', false, 'revenue'),
  acc('5', null, true, 'expense'),
  acc('51', '5', true, 'expense', true), // cost of sales group
  acc('511', '51', false, 'expense'),
  acc('52', '5', false, 'expense'),
];

const t = (debit: number, credit: number): AccountMoneyTotals => ({
  totalDebitMinorUnits: String(debit),
  totalCreditMinorUnits: String(credit),
});

function setup(lines: Partial<JournalEntryLineRepository> = {}) {
  const journalEntryLines = {
    sumPostedByAccounts: jest.fn(),
    listPostedByAccounts: jest.fn(),
    ...lines,
  } as unknown as JournalEntryLineRepository;
  const service = new AccountingReportsService(
    { list: jest.fn().mockResolvedValue(ACCOUNTS) } as unknown as ChartOfAccountRepository,
    journalEntryLines,
    {} as AccountingPeriodRepository,
    {} as FiscalYearRepository,
    { getOrCreate: jest.fn().mockResolvedValue({ cogsAccountId: null }) } as unknown as AccountingSettingsRepository,
    {} as BankAccountRepository,
    { get: jest.fn().mockResolvedValue({ currencyCode: 'EGP' }) } as unknown as TenantSettingsService,
    {} as LedgerAmountService,
  );
  return { service, journalEntryLines };
}

const minor = (m: { toMinorUnits(): bigint }) => m.toMinorUnits().toString();

describe('AccountingReportsService.trialBalance', () => {
  // Opening (before 2026-02-01): cash 1000 Dr / capital-ish liability 1000 Cr.
  // Period: sale 500 cash/revenue; cost 200 to 511 from bank; rent 50 from cash.
  const opening = { '111': t(1000, 0), '21': t(0, 1000) };
  const period = { '111': t(500, 50), '112': t(0, 200), '41': t(0, 500), '511': t(200, 0), '52': t(50, 0) };

  function sums() {
    return jest.fn(async (_db: unknown, _ids: string[], fromDate?: string) => (fromDate ? period : opening));
  }

  it('shows opening, period and closing columns per leaf account and balances', async () => {
    const { service, journalEntryLines } = setup({ sumPostedByAccounts: sums() });
    const report = await service.trialBalance(db, { fromDate: '2026-02-01', toDate: '2026-02-28', branchId: 'b1' });

    // the opening query ends the day before fromDate and carries the branch filter
    expect(journalEntryLines.sumPostedByAccounts).toHaveBeenCalledWith(db, expect.any(Array), undefined, '2026-01-31', {
      branchId: 'b1',
      branchIds: undefined,
      costCenterId: undefined,
    });
    const cash = report.rows.find((r) => r.accountId === '111')!;
    expect(minor(cash.openingDebit)).toBe('1000');
    expect(minor(cash.periodDebit)).toBe('500');
    expect(minor(cash.periodCredit)).toBe('50');
    expect(minor(cash.closingDebit)).toBe('1450');
    expect(minor(cash.closingCredit)).toBe('0');
    expect(minor(cash.totalDebit)).toBe('1500');

    const bank = report.rows.find((r) => r.accountId === '112')!;
    expect(minor(bank.closingCredit)).toBe('200');
    expect(minor(bank.balance)).toBe('-200');

    expect(report.rows.map((r) => r.accountId)).toEqual(['111', '112', '21', '41', '511', '52']);
    expect(minor(report.totals.closingDebit)).toBe(minor(report.totals.closingCredit));
    expect(minor(report.totals.periodDebit)).toBe('750');
    expect(report.isBalanced).toBe(true);
  });

  it('rolls leaves up to a level so group rows carry their subtree', async () => {
    const { service } = setup({ sumPostedByAccounts: sums() });
    const report = await service.trialBalance(db, { fromDate: '2026-02-01', toDate: '2026-02-28', level: 2 });

    expect(report.rows.map((r) => r.accountId)).toEqual(['11', '21', '41', '51', '52']);
    const cashAndBanks = report.rows.find((r) => r.accountId === '11')!;
    expect(cashAndBanks.isGroup).toBe(true);
    expect(cashAndBanks.level).toBe(2);
    expect(minor(cashAndBanks.periodDebit)).toBe('500');
    expect(minor(cashAndBanks.periodCredit)).toBe('250');
    expect(minor(cashAndBanks.closingDebit)).toBe('1250');
    expect(report.isBalanced).toBe(true);
  });

  it('keeps the asOfDate-only form: no opening, cumulative period', async () => {
    const sumPostedByAccounts = jest.fn().mockResolvedValue({ '111': t(300, 0), '41': t(0, 300) });
    const { service } = setup({ sumPostedByAccounts });
    const report = await service.trialBalance(db, { toDate: '2026-03-31' });
    expect(sumPostedByAccounts).toHaveBeenCalledTimes(1);
    expect(report.asOfDate).toBe('2026-03-31');
    expect(report.fromDate).toBeNull();
    expect(minor(report.totalDebit)).toBe('300');
    expect(minor(report.rows[0].openingDebit)).toBe('0');
  });
});

describe('AccountingReportsService.incomeStatement', () => {
  it('splits cost of sales from operating expenses and reports gross profit', async () => {
    const sumPostedByAccounts = jest.fn().mockResolvedValue({ '41': t(0, 1000), '511': t(600, 0), '52': t(100, 0) });
    const { service } = setup({ sumPostedByAccounts });
    const report = await service.incomeStatement(db, '2026-01-01', '2026-12-31', { branchIds: ['b1', 'b2'] });

    expect(sumPostedByAccounts).toHaveBeenCalledWith(db, expect.any(Array), '2026-01-01', '2026-12-31', {
      excludeSourceReferenceTypes: [YEAR_END_CLOSING_SOURCE],
      costCenterId: undefined,
      branchId: undefined,
      branchIds: ['b1', 'b2'],
    });
    expect(report.costOfSalesRows.map((r) => r.accountId)).toEqual(['511']);
    expect(report.expenseRows.map((r) => r.accountId)).toEqual(['52']);
    expect(minor(report.totalRevenue)).toBe('1000');
    expect(minor(report.totalCostOfSales)).toBe('600');
    expect(minor(report.grossProfit)).toBe('400');
    expect(minor(report.totalExpense)).toBe('100');
    expect(minor(report.netIncome)).toBe('300');
  });
});

describe('AccountingReportsService.generalLedger', () => {
  const line = (over: Partial<PostedLedgerLine>): PostedLedgerLine => ({
    id: 'l',
    journalEntryId: '00000000-0000-4000-8000-000000000001',
    accountId: '111',
    entryNumber: 'JE-1',
    entryDate: '2026-02-03',
    description: 'فاتورة بيع',
    sourceReferenceType: 'sales_invoice',
    sourceReferenceId: 'inv-1',
    debitAmountMinorUnits: '0',
    creditAmountMinorUnits: '0',
    isReconciled: false,
    reconciledAt: null,
    ...over,
  });

  it('combines every leaf under a group account with an account per line and a running balance', async () => {
    const sumPostedByAccounts = jest.fn().mockResolvedValue({ '111': t(1000, 0), '112': t(0, 100) });
    const listPostedByAccounts = jest.fn().mockResolvedValue([
      line({ id: 'a', accountId: '111', debitAmountMinorUnits: '500' }),
      line({ id: 'b', accountId: '112', creditAmountMinorUnits: '200' }),
    ]);
    const { service } = setup({ sumPostedByAccounts, listPostedByAccounts });
    const report = await service.generalLedger(db, '11', '2026-02-01', '2026-02-28', { costCenterId: 'cc' });

    expect(listPostedByAccounts).toHaveBeenCalledWith(db, expect.arrayContaining(['111', '112']), {
      fromDate: '2026-02-01',
      toDate: '2026-02-28',
      costCenterId: 'cc',
      branchId: undefined,
      branchIds: undefined,
    });
    expect(report.isGroup).toBe(true);
    expect(minor(report.openingBalance)).toBe('900');
    expect(report.lines.map((l) => [l.accountCode, minor(l.runningBalance)])).toEqual([
      ['111', '1400'],
      ['112', '1200'],
    ]);
    expect(report.lines[0]).toMatchObject({ sourceReferenceType: 'sales_invoice', sourceReferenceId: 'inv-1', description: 'فاتورة بيع' });
    expect(minor(report.closingBalance)).toBe('1200');
  });

  it('throws for an unknown account', async () => {
    const { service } = setup();
    await expect(service.generalLedger(db, 'nope')).rejects.toThrow();
  });
});
