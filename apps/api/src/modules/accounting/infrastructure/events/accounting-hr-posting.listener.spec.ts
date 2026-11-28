import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import type { TenantConnectionManager } from '../../../../shared/tenancy/tenant-connection-manager';
import type { DomainEventPayload } from '../../../../shared/events/domain-event';
import type { JournalEntriesService } from '../../application/services/journal-entries.service';
import type { AccountingSettingsService } from '../../application/services/accounting-settings.service';
import type { LedgerAmountService } from '../../application/services/ledger-amount.service';
import { AccountingHrPostingListener } from './accounting-hr-posting.listener';

/** A treasury with its own chart account 'box-account'; payroll lines grouped by employee branch from `payrollByBranch`. */
let payrollByBranch: { branch_id: string | null; expense: string }[] = [];
const db = {
  selectFrom: () => {
    const chain = {
      select: () => chain,
      where: () => chain,
      innerJoin: () => chain,
      groupBy: () => chain,
      execute: async () => payrollByBranch,
      executeTakeFirst: async () => ({ chart_of_account_id: 'box-account', kind: 'cash' }),
    };
    return chain;
  },
} as unknown as Kysely<TenantDatabase>;

function payload(eventType: 'disbursed' | 'repaid'): DomainEventPayload {
  return {
    schema: 's',
    entityType: eventType === 'disbursed' ? 'loan' : 'loan_repayment',
    entityId: 'doc-1',
    action: eventType,
    actorUserId: null,
    occurredAt: new Date('2026-02-01T10:00:00Z'),
    metadata: {
      number: 'LR-00001',
      loanNumber: 'LN-00001',
      date: '2026-02-01',
      treasuryId: 'box',
      employeeName: 'أحمد',
      amount: { amountMinorUnits: '150000', currency: 'EGP' },
    },
  };
}

describe('AccountingHrPostingListener', () => {
  const createAuto = jest.fn().mockResolvedValue({});
  function listener(advances: string | null) {
    return new AccountingHrPostingListener(
      { getClient: () => db } as unknown as TenantConnectionManager,
      { createAuto } as unknown as JournalEntriesService,
      { get: async () => ({ employeeAdvancesAccountId: advances, cashAccountId: 'cash' }) } as unknown as AccountingSettingsService,
      { toLedger: async (_db: unknown, a: { amountMinorUnits: string }) => ({ amountMinorUnits: a.amountMinorUnits }) } as unknown as LedgerAmountService,
    );
  }
  beforeEach(() => createAuto.mockClear());

  it('books a pay-out as an asset: Dr employee advances / Cr the treasury', async () => {
    await listener('advances').handleDisbursed(payload('disbursed'));
    const entry = createAuto.mock.calls[0][1];
    expect(entry.lines).toEqual([
      { accountId: 'advances', debitAmountMinorUnits: '150000', creditAmountMinorUnits: '0' },
      { accountId: 'box-account', debitAmountMinorUnits: '0', creditAmountMinorUnits: '150000' },
    ]);
    expect(entry).toMatchObject({ entryDate: '2026-02-01', sourceReferenceType: 'hr_loan', sourceReferenceId: 'doc-1' });
  });

  it('books cash paid back the other way round', async () => {
    await listener('advances').handleRepaid(payload('repaid'));
    expect(createAuto.mock.calls[0][1].lines.map((l: { accountId: string }) => l.accountId)).toEqual(['box-account', 'advances']);
    expect(createAuto.mock.calls[0][1].sourceReferenceType).toBe('hr_loan_repayment');
  });

  it('reports a missing account mapping (the outbox retries it)', async () => {
    await expect(listener(null).handleDisbursed(payload('disbursed'))).rejects.toMatchObject({ code: 'ACCOUNTING_SETTINGS.MAPPING_MISSING' });
  });

  it('books a payroll: Dr expense = net + installments / Cr advances / Cr salaries payable', async () => {
    const l = new AccountingHrPostingListener(
      { getClient: () => db } as unknown as TenantConnectionManager,
      { createAuto } as unknown as JournalEntriesService,
      {
        get: async () => ({ employeeAdvancesAccountId: 'advances', salariesExpenseAccountId: 'expense', salariesPayableAccountId: 'payable' }),
      } as unknown as AccountingSettingsService,
      { toLedger: async (_db: unknown, a: { amountMinorUnits: string }) => ({ amountMinorUnits: a.amountMinorUnits }) } as unknown as LedgerAmountService,
    );
    await l.handlePayrollPosted({
      ...payload('disbursed'),
      entityId: 'run-1',
      metadata: { number: 'PR-00001', month: '2026-03', date: '2026-03-31', currency: 'EGP', expenseMinorUnits: '1100000', loanMinorUnits: '100000', netMinorUnits: '1000000' },
    });
    const entry = createAuto.mock.calls[0][1];
    expect(entry.lines).toEqual([
      { accountId: 'expense', debitAmountMinorUnits: '1100000', creditAmountMinorUnits: '0', branchId: null },
      { accountId: 'advances', debitAmountMinorUnits: '0', creditAmountMinorUnits: '100000' },
      { accountId: 'payable', debitAmountMinorUnits: '0', creditAmountMinorUnits: '1000000' },
    ]);
    expect(entry).toMatchObject({ entryDate: '2026-03-31', sourceReferenceType: 'hr_payroll' });

    createAuto.mockClear();
    await l.handlePayrollPaid({
      ...payload('disbursed'),
      entityId: 'pay-1',
      metadata: { number: 'PP-00001', runNumber: 'PR-00001', date: '2026-04-01', treasuryId: 'box', amount: { amountMinorUnits: '1000000', currency: 'EGP' } },
    });
    expect(createAuto.mock.calls[0][1].lines.map((x: { accountId: string }) => x.accountId)).toEqual(['payable', 'box-account']);
  });

  it('splits the salary cost by each employee branch (migration 0130), the last share taking the rounding', async () => {
    payrollByBranch = [
      { branch_id: 'maadi', expense: '300000' },
      { branch_id: 'main', expense: '800000' },
    ];
    const l = new AccountingHrPostingListener(
      { getClient: () => db } as unknown as TenantConnectionManager,
      { createAuto } as unknown as JournalEntriesService,
      {
        get: async () => ({ employeeAdvancesAccountId: 'advances', salariesExpenseAccountId: 'expense', salariesPayableAccountId: 'payable' }),
      } as unknown as AccountingSettingsService,
      { toLedger: async (_db: unknown, a: { amountMinorUnits: string }) => ({ amountMinorUnits: a.amountMinorUnits }) } as unknown as LedgerAmountService,
    );
    createAuto.mockClear();
    await l.handlePayrollPosted({
      ...payload('disbursed'),
      entityId: 'run-2',
      metadata: { number: 'PR-00002', month: '2026-04', date: '2026-04-30', currency: 'EGP', expenseMinorUnits: '1100001', loanMinorUnits: '0', netMinorUnits: '1100001' },
    });
    const debits = createAuto.mock.calls[0][1].lines.filter((x: { debitAmountMinorUnits: string }) => x.debitAmountMinorUnits !== '0');
    expect(debits).toEqual([
      { accountId: 'expense', debitAmountMinorUnits: '300000', creditAmountMinorUnits: '0', branchId: 'maadi' },
      { accountId: 'expense', debitAmountMinorUnits: '800001', creditAmountMinorUnits: '0', branchId: 'main' },
    ]);
    payrollByBranch = [];
  });

  describe('gap #17 voids and reversals (migration 0145)', () => {
    const reverseAutoEntriesOf = jest.fn();
    function voids() {
      return new AccountingHrPostingListener(
        { getClient: () => db } as unknown as TenantConnectionManager,
        { createAuto, reverseAutoEntriesOf } as unknown as JournalEntriesService,
        { get: async () => ({}) } as unknown as AccountingSettingsService,
        {} as unknown as LedgerAmountService,
      );
    }
    const voidPayload = (metadata: Record<string, unknown>): DomainEventPayload => ({
      schema: 's',
      entityType: 'x',
      entityId: 'doc-9',
      action: 'voided',
      actorUserId: null,
      occurredAt: new Date('2026-03-01T10:00:00Z'),
      metadata,
    });
    const money = { amountMinorUnits: '150000', currency: 'EGP' };
    beforeEach(() => reverseAutoEntriesOf.mockReset().mockResolvedValue(1));

    it.each([
      ['handleLoanVoided', 'hr_loan'],
      ['handleRepaymentVoided', 'hr_loan_repayment'],
      ['handlePayrollPaymentVoided', 'hr_payroll_payment'],
    ] as const)('%s mirrors the %s entry on the void date', async (handler, type) => {
      await voids()[handler](voidPayload({ number: 'N-1', loanNumber: 'LN-1', runNumber: 'PR-1', voidDate: '2026-03-02', reason: 'خطأ', amount: money }));
      expect(reverseAutoEntriesOf).toHaveBeenCalledWith(db, 'doc-9', expect.objectContaining({ sourceReferenceTypes: [type], entryDate: '2026-03-02' }));
      expect(reverseAutoEntriesOf.mock.calls[0][2].description).toContain('(خطأ)');
    });

    it('mirrors a reversed run on its reversal date', async () => {
      await voids().handlePayrollReversed(
        voidPayload({ number: 'PR-1', month: '2026-01', reversalDate: '2026-01-31', reason: 'خطأ', expenseMinorUnits: '500000' }),
      );
      expect(reverseAutoEntriesOf).toHaveBeenCalledWith(db, 'doc-9', expect.objectContaining({ sourceReferenceTypes: ['hr_payroll'], entryDate: '2026-01-31' }));
    });

    it('waits (throws for a retry) while the original entry is not booked yet', async () => {
      reverseAutoEntriesOf.mockResolvedValue(0);
      await expect(
        voids().handlePayrollPaymentVoided(voidPayload({ number: 'PP-1', runNumber: 'PR-1', voidDate: '2026-03-02', reason: 'x', amount: money })),
      ).rejects.toMatchObject({ code: 'JOURNAL_ENTRY.VOID_BEFORE_POSTING' });
      // a run that booked nothing has nothing to wait for
      await expect(
        voids().handlePayrollReversed(voidPayload({ number: 'PR-1', month: '2026-01', reversalDate: '2026-01-31', reason: 'x', expenseMinorUnits: '0' })),
      ).resolves.toBeUndefined();
    });
  });
});

