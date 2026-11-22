import { Money } from '@erp-platform/shared-kernel';
import type { JournalEntryLine, JournalEntryWithLines } from '../../domain/journal-entry.entity';
import { journalPrintBody } from './journal-entry.print-provider';

function line(overrides: Partial<JournalEntryLine>): JournalEntryLine {
  return {
    id: 'l',
    journalEntryId: 'je-1',
    accountId: 'acc-cash',
    debitAmount: Money.zero('EGP'),
    creditAmount: Money.zero('EGP'),
    description: null,
    lineOrder: 0,
    costCenterId: null,
    branchId: null,
    parties: { customerId: null, supplierId: null, employeeId: null, treasuryId: null },
    isReconciled: false,
    reconciledAt: null,
    createdAt: new Date(),
    ...overrides,
  };
}

const entry: JournalEntryWithLines = {
  id: 'je-1',
  entryNumber: 'JE-0042',
  entryDate: '2026-11-15',
  currency: 'EGP',
  status: 'draft',
  source: 'manual',
  description: 'إيجار نوفمبر',
  reversalOfEntryId: null,
  postedAt: null,
  notes: 'ملاحظة',
  customFields: {},
  sourceReferenceType: null,
  sourceReferenceId: null,
  branchId: 'b1',
  createdAt: new Date(),
  updatedAt: new Date(),
  lines: [
    line({
      id: 'l1',
      accountId: 'acc-rent',
      debitAmount: Money.fromMinorUnits(1500000n, 'EGP'),
      costCenterId: 'cc-1',
      description: 'إيجار المخزن',
    }),
    line({
      id: 'l2',
      accountId: 'acc-cash',
      creditAmount: Money.fromMinorUnits(1500000n, 'EGP'),
      parties: { customerId: null, supplierId: null, employeeId: null, treasuryId: 't1', treasuryName: 'الخزينة الرئيسية' },
    }),
  ],
};

describe('journalPrintBody', () => {
  const body = journalPrintBody(entry, {
    accounts: new Map([
      ['acc-rent', { code: '5201', name: 'مصروف إيجار' }],
      ['acc-cash', { code: '1101', name: 'النقدية' }],
    ]),
    costCenters: new Map([['cc-1', { code: 'CC1', name: 'المخزن' }]]),
    branchName: 'الفرع الرئيسي',
  });

  it('prints one row per line with account, party / treasury, cost center and one side', () => {
    expect(body.journal?.rows).toEqual([
      {
        accountCode: '5201',
        accountName: 'مصروف إيجار',
        party: null,
        description: 'إيجار المخزن',
        costCenter: 'CC1 — المخزن',
        debit: { amountMinorUnits: '1500000', currency: 'EGP' },
        credit: null,
      },
      {
        accountCode: '1101',
        accountName: 'النقدية',
        party: 'الخزينة الرئيسية',
        description: null,
        costCenter: null,
        debit: null,
        credit: { amountMinorUnits: '1500000', currency: 'EGP' },
      },
    ]);
  });

  it('totals both sides and writes the amount in words', () => {
    expect(body.journal?.totalDebit).toEqual({ amountMinorUnits: '1500000', currency: 'EGP' });
    expect(body.journal?.totalCredit).toEqual({ amountMinorUnits: '1500000', currency: 'EGP' });
    expect(body.totals?.amountInWords).toBeTruthy();
  });

  it('marks a draft, and carries the header facts and signature boxes', () => {
    expect(body.title).toBe('سند قيد');
    expect(body.number).toBe('JE-0042');
    expect(body.statusLabel).toBe('مسودة');
    expect(body.fields).toEqual(
      expect.arrayContaining([
        { label: 'الفرع', value: 'الفرع الرئيسي' },
        { label: 'البيان', value: 'إيجار نوفمبر' },
      ]),
    );
    expect(body.signatureLabels).toEqual(['المُعِد', 'المراجع', 'المعتمد']);
  });

  it('prints no watermark on a posted entry', () => {
    expect(journalPrintBody({ ...entry, status: 'posted' }, { accounts: new Map(), costCenters: new Map() }).statusLabel).toBeNull();
  });
});
