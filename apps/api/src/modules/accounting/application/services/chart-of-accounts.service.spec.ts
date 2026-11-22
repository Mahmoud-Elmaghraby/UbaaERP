import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import type { ChartOfAccountRepository } from '../ports/chart-of-account.repository';
import { ChartOfAccountsService, assertCostOfSalesAllowed } from './chart-of-accounts.service';

const db = {} as Kysely<TenantDatabase>;

describe('cost of sales flag', () => {
  it('is allowed on expense accounts only, and can always be turned off', () => {
    expect(() => assertCostOfSalesAllowed(true, 'expense')).not.toThrow();
    expect(() => assertCostOfSalesAllowed(false, 'revenue')).not.toThrow();
    expect(() => assertCostOfSalesAllowed(undefined, 'asset')).not.toThrow();
    expect(() => assertCostOfSalesAllowed(true, 'revenue')).toThrow(
      expect.objectContaining({ code: 'CHART_OF_ACCOUNT.COST_OF_SALES_NOT_EXPENSE' }),
    );
  });

  it('update refuses it on a non-expense account before writing', async () => {
    const repository = {
      findById: jest.fn().mockResolvedValue({ id: 'a', code: '41', name: 'مبيعات', accountType: 'revenue', isSystem: false }),
      update: jest.fn(),
    } as unknown as ChartOfAccountRepository;
    const service = new ChartOfAccountsService(repository);
    await expect(service.update(db, 'a', { isCostOfSales: true })).rejects.toMatchObject({
      code: 'CHART_OF_ACCOUNT.COST_OF_SALES_NOT_EXPENSE',
    });
    expect(repository.update).not.toHaveBeenCalled();
  });

  it('create refuses it on a non-expense account', async () => {
    const repository = { create: jest.fn() } as unknown as ChartOfAccountRepository;
    const service = new ChartOfAccountsService(repository);
    await expect(
      service.create(db, { code: '9', name: 'x', accountType: 'asset', normalBalance: 'debit', isCostOfSales: true }),
    ).rejects.toMatchObject({ code: 'CHART_OF_ACCOUNT.COST_OF_SALES_NOT_EXPENSE' });
    expect(repository.create).not.toHaveBeenCalled();
  });
});
