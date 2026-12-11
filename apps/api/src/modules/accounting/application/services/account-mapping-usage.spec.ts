import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import { assertAccountNotMapped, describeUsages, findAccountMappingUsages } from './account-mapping-usage';
import { ChartOfAccountsService } from './chart-of-accounts.service';

/**
 * A minimal stand-in for the Kysely query builder: every chain on a table resolves to that
 * table's fixture rows (the filters themselves are SQL, covered by the integration suite); the
 * `wheres` log lets a test check the active-only filter was applied.
 */
function fakeDb(fixtures: Record<string, unknown[]>) {
  const wheres: string[] = [];
  const builder = (table: string) => {
    const chain: Record<string, unknown> = {
      select: () => chain,
      innerJoin: () => chain,
      distinct: () => chain,
      where: (column: unknown, op?: string, value?: unknown) => {
        if (typeof column === 'string') wheres.push(`${table}.${column} ${op} ${String(value)}`);
        return chain;
      },
      orderBy: () => chain,
      execute: async () => fixtures[table] ?? [],
      executeTakeFirst: async () => (fixtures[table] ?? [])[0],
    };
    return chain;
  };
  return { db: { selectFrom: (table: string) => builder(table) } as unknown as Kysely<TenantDatabase>, wheres };
}

const ACCOUNT = { id: 'acc-1', code: '111', name: 'النقدية' };

describe('findAccountMappingUsages', () => {
  it('names every place the account is mapped', async () => {
    const { db } = fakeDb({
      accounting_settings: [{ cash_account_id: 'acc-1', revenue_account_id: 'other', salaries_payable_account_id: 'acc-1' }],
      treasuries: [{ name: 'الخزينة الرئيسية' }],
      treasury_categories: [{ name: 'إيجار' }],
      stock_adjustment_reasons: [{ name: 'هالك' }],
      fixed_assets: [{ code: 'FA-1', name: 'سيارة' }],
    });
    const usages = await findAccountMappingUsages(db, 'acc-1', 'delete');
    expect(usages.map((u) => u.label)).toEqual([
      'إعدادات المحاسبة: حساب النقدية',
      'إعدادات المحاسبة: رواتب مستحقة',
      'خزينة: الخزينة الرئيسية',
      'بند مصروفات/إيرادات: إيجار',
      'سبب تسوية مخزون: هالك',
      'أصل ثابت: FA-1 — سيارة',
    ]);
  });

  it('looks only at records still in use when deactivating', async () => {
    const { db, wheres } = fakeDb({});
    await findAccountMappingUsages(db, 'acc-1', 'deactivate');
    expect(wheres).toEqual(
      expect.arrayContaining([
        'treasuries.is_active = true',
        'treasury_categories.is_active = true',
        'stock_adjustment_reasons.is_active = true',
        'fixed_assets.status != disposed',
      ]),
    );
  });

  it('looks at every record when deleting', async () => {
    const { db, wheres } = fakeDb({});
    await findAccountMappingUsages(db, 'acc-1', 'delete');
    expect(wheres.some((w) => w.includes('is_active') || w.includes('status'))).toBe(false);
  });
});

describe('assertAccountNotMapped', () => {
  it('passes when nothing maps the account', async () => {
    const { db } = fakeDb({ accounting_settings: [{ cash_account_id: 'other' }] });
    await expect(assertAccountNotMapped(db, ACCOUNT, 'deactivate')).resolves.toBeUndefined();
  });

  it('refuses with CHART_OF_ACCOUNT.IN_USE_BY_MAPPING naming where it is used', async () => {
    const { db } = fakeDb({ accounting_settings: [{ cash_account_id: 'acc-1' }], treasuries: [{ name: 'خزينة الفرع' }] });
    await expect(assertAccountNotMapped(db, ACCOUNT, 'deactivate')).rejects.toMatchObject({
      code: 'CHART_OF_ACCOUNT.IN_USE_BY_MAPPING',
      params: { code: '111', name: 'النقدية', count: 2, usage: 'إعدادات المحاسبة: حساب النقدية، خزينة: خزينة الفرع' },
    });
  });
});

describe('describeUsages', () => {
  it('lists the first three and counts the rest', () => {
    const usages = ['أ', 'ب', 'ج', 'د', 'ه'].map((label) => ({ label }));
    expect(describeUsages(usages)).toBe('أ، ب، ج و2 غيرهم');
  });
});

describe('ChartOfAccountsService guards', () => {
  const existing = { ...ACCOUNT, accountType: 'asset', isSystem: false, isGroup: false, isActive: true };

  it('refuses deactivating a mapped account before writing', async () => {
    const { db } = fakeDb({ accounting_settings: [{ cash_account_id: 'acc-1' }] });
    const repository = { findById: jest.fn().mockResolvedValue(existing), update: jest.fn() };
    const service = new ChartOfAccountsService(repository as never);
    await expect(service.update(db, 'acc-1', { isActive: false })).rejects.toMatchObject({ code: 'CHART_OF_ACCOUNT.IN_USE_BY_MAPPING' });
    expect(repository.update).not.toHaveBeenCalled();
  });

  it('refuses deleting a mapped account before writing', async () => {
    const { db } = fakeDb({ treasury_categories: [{ name: 'إيجار' }] });
    const repository = { findById: jest.fn().mockResolvedValue(existing), delete: jest.fn() };
    const service = new ChartOfAccountsService(repository as never);
    await expect(service.delete(db, 'acc-1')).rejects.toMatchObject({ code: 'CHART_OF_ACCOUNT.IN_USE_BY_MAPPING' });
    expect(repository.delete).not.toHaveBeenCalled();
  });

  it('lets an unmapped account be deactivated', async () => {
    const { db } = fakeDb({});
    const repository = { findById: jest.fn().mockResolvedValue(existing), update: jest.fn().mockResolvedValue({ ...existing, isActive: false }) };
    const service = new ChartOfAccountsService(repository as never);
    await expect(service.update(db, 'acc-1', { isActive: false })).resolves.toMatchObject({ isActive: false });
  });
});
