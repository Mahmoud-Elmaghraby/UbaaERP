import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import type { TenantConnectionManager } from '../../../../shared/tenancy/tenant-connection-manager';
import type { DomainEventPayload } from '../../../../shared/events/domain-event';
import type { VanSettlementApprovedMetadata } from '../../../../shared/events/van-settlement-event';
import type { JournalEntriesService } from '../../application/services/journal-entries.service';
import type { AccountingSettingsService } from '../../application/services/accounting-settings.service';
import { AccountingVanSettlementPostingListener } from './accounting-van-settlement-posting.listener';

jest.mock('../../application/services/treasury-account-resolver', () => ({
  ...jest.requireActual('../../application/services/treasury-account-resolver'),
  resolveTreasuryAccount: async (_db: unknown, _s: unknown, input: { treasuryId: string }) => `acc:${input.treasuryId}`,
}));
jest.mock('../../application/services/posting-accounts', () => ({
  loadVariantAccounts: async () => ({ accountFor: (_v: string, _k: string, fallback: string) => fallback }),
}));

/** Every account is postable. */
const db = {
  selectFrom: () => {
    const chain = {
      select: () => chain,
      where: (_c: string, _o: string, ids: string[]) => {
        rows = ids.map((id) => ({ id, name: id, is_active: true, is_group: false }));
        return chain;
      },
      execute: async () => rows,
    };
    let rows: unknown[] = [];
    return chain;
  },
} as unknown as Kysely<TenantDatabase>;

const SETTINGS = {
  employeeAdvancesAccountId: 'advances',
  cashOverShortAccountId: 'over-short',
  inventoryAdjustmentAccountId: 'inv-adj',
  inventoryAccountId: 'inventory',
  otherIncomeAccountId: 'other-income',
};

function payload(meta: Partial<VanSettlementApprovedMetadata>): DomainEventPayload {
  return {
    schema: 's',
    entityType: 'van_settlement',
    entityId: 'vs-1',
    action: 'approved',
    actorUserId: null,
    occurredAt: new Date('2026-11-30T18:00:00Z'),
    metadata: {
      number: 'VS-00001',
      date: '2026-11-30',
      currency: 'EGP',
      repName: 'سيد',
      branchId: null,
      employeeId: 'emp-1',
      cashTreasuryId: 'rep-box',
      handOverTreasuryId: 'main-box',
      handOverMinorUnits: '0',
      cashDifferenceMinorUnits: '0',
      cashTreatment: null,
      stockTreatment: null,
      reasonAccountId: null,
      stock: [],
      stockChargeMinorUnits: '0',
      ...meta,
    } as unknown as Record<string, unknown>,
  };
}

describe('AccountingVanSettlementPostingListener', () => {
  const createAuto = jest.fn().mockResolvedValue({});
  const listener = new AccountingVanSettlementPostingListener(
    { getClient: () => db } as unknown as TenantConnectionManager,
    { createAuto } as unknown as JournalEntriesService,
    { get: async () => SETTINGS } as unknown as AccountingSettingsService,
  );
  beforeEach(() => createAuto.mockClear());
  const lines = () => createAuto.mock.calls[0][1].lines as { accountId: string; debitAmountMinorUnits: string; creditAmountMinorUnits: string; employeeId?: string }[];

  it('hands the cash over and charges the cash shortage to the rep', async () => {
    await listener.handleApproved(payload({ handOverMinorUnits: '90000', cashDifferenceMinorUnits: '-10000', cashTreatment: 'rep' }));
    expect(createAuto.mock.calls[0][1]).toMatchObject({ entryDate: '2026-11-30', sourceReferenceType: 'van_settlement', sourceReferenceId: 'vs-1' });
    expect(lines()).toEqual([
      { accountId: 'acc:main-box', debitAmountMinorUnits: '90000', creditAmountMinorUnits: '0' },
      { accountId: 'advances', debitAmountMinorUnits: '10000', creditAmountMinorUnits: '0' },
      { accountId: 'acc:rep-box', debitAmountMinorUnits: '0', creditAmountMinorUnits: '100000' },
    ]);
  });

  it('books a cash surplus as income and a shortage as an expense', async () => {
    await listener.handleApproved(payload({ cashDifferenceMinorUnits: '500' }));
    expect(lines()).toEqual([
      { accountId: 'acc:rep-box', debitAmountMinorUnits: '500', creditAmountMinorUnits: '0' },
      { accountId: 'over-short', debitAmountMinorUnits: '0', creditAmountMinorUnits: '500' },
    ]);
    createAuto.mockClear();
    await listener.handleApproved(payload({ cashDifferenceMinorUnits: '-500', cashTreatment: 'expense' }));
    expect(lines()).toEqual([
      { accountId: 'over-short', debitAmountMinorUnits: '500', creditAmountMinorUnits: '0' },
      { accountId: 'acc:rep-box', debitAmountMinorUnits: '0', creditAmountMinorUnits: '500' },
    ]);
  });

  it('charges a stock shortage to the rep at the selling price, the excess over cost to other income', async () => {
    await listener.handleApproved(
      payload({
        stockTreatment: 'rep',
        stock: [{ productVariantId: 'v1', shortageCostMinorUnits: '4500', surplusCostMinorUnits: '0' }],
        stockChargeMinorUnits: '6000',
      }),
    );
    expect(lines()).toEqual([
      { accountId: 'advances', debitAmountMinorUnits: '6000', creditAmountMinorUnits: '0' },
      { accountId: 'inventory', debitAmountMinorUnits: '0', creditAmountMinorUnits: '4500' },
      { accountId: 'other-income', debitAmountMinorUnits: '0', creditAmountMinorUnits: '1500' },
    ]);
  });

  it('books a stock shortage as an expense and a surplus as a gain on the van-shortage reason', async () => {
    await listener.handleApproved(
      payload({
        stockTreatment: 'expense',
        reasonAccountId: 'van-shortage',
        stock: [
          { productVariantId: 'v1', shortageCostMinorUnits: '4500', surplusCostMinorUnits: '0' },
          { productVariantId: 'v2', shortageCostMinorUnits: '0', surplusCostMinorUnits: '1000' },
        ],
        stockChargeMinorUnits: '4500',
      }),
    );
    expect(lines()).toEqual([
      { accountId: 'van-shortage', debitAmountMinorUnits: '3500', creditAmountMinorUnits: '0' },
      { accountId: 'inventory', debitAmountMinorUnits: '0', creditAmountMinorUnits: '3500' },
    ]);
  });
});
