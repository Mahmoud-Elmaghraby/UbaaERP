import {
  buildVariantAccountResolver,
  categoryAccount,
  splitByWeights,
  type CategoryAccountsRow,
} from './posting-accounts';

function tree(rows: Partial<CategoryAccountsRow>[]): Map<string, CategoryAccountsRow> {
  return new Map(
    rows.map((row) => [
      row.id!,
      { parentId: null, revenueAccountId: null, cogsAccountId: null, inventoryAccountId: null, ...row } as CategoryAccountsRow,
    ]),
  );
}

describe('categoryAccount', () => {
  const categories = tree([
    { id: 'chocolate', revenueAccountId: 'rev-choc', inventoryAccountId: 'inv-choc' },
    { id: 'dark', parentId: 'chocolate', revenueAccountId: 'rev-dark' },
    { id: 'bars', parentId: 'dark' },
    { id: 'candy' },
  ]);

  it("uses the category's own account", () => {
    expect(categoryAccount('dark', categories, 'revenue')).toBe('rev-dark');
  });

  it('walks up the parents until one has the account', () => {
    expect(categoryAccount('bars', categories, 'revenue')).toBe('rev-dark');
    expect(categoryAccount('bars', categories, 'inventory')).toBe('inv-choc');
  });

  it('returns null when no category up the chain has one (the default applies)', () => {
    expect(categoryAccount('bars', categories, 'cogs')).toBeNull();
    expect(categoryAccount('candy', categories, 'revenue')).toBeNull();
    expect(categoryAccount(null, categories, 'revenue')).toBeNull();
    expect(categoryAccount('missing', categories, 'revenue')).toBeNull();
  });

  it('stops on a cycle instead of looping', () => {
    const cyclic = tree([
      { id: 'a', parentId: 'b' },
      { id: 'b', parentId: 'a' },
    ]);
    expect(categoryAccount('a', cyclic, 'revenue')).toBeNull();
  });
});

describe('buildVariantAccountResolver', () => {
  const categories = tree([{ id: 'chocolate', cogsAccountId: 'cogs-choc' }, { id: 'candy' }]);
  const resolver = buildVariantAccountResolver(
    new Map([
      ['v-choc', 'chocolate'],
      ['v-candy', 'candy'],
      ['v-none', null],
    ]),
    categories,
  );

  it("resolves a variant through its product's category, else the fallback", () => {
    expect(resolver.accountFor('v-choc', 'cogs', 'cogs-default')).toBe('cogs-choc');
    expect(resolver.accountFor('v-candy', 'cogs', 'cogs-default')).toBe('cogs-default');
    expect(resolver.accountFor('v-none', 'cogs', 'cogs-default')).toBe('cogs-default');
    expect(resolver.accountFor(null, 'cogs', 'cogs-default')).toBe('cogs-default');
    expect(resolver.accountFor('unknown', 'cogs', 'cogs-default')).toBe('cogs-default');
  });

  it('tells whether any loaded variant has a category account', () => {
    expect(resolver.hasCategoryAccounts('cogs')).toBe(true);
    expect(resolver.hasCategoryAccounts('revenue')).toBe(false);
  });
});

describe('splitByWeights', () => {
  it('splits in proportion and keeps the exact total (leftover on the heaviest)', () => {
    const parts = splitByWeights(
      1000n,
      new Map([
        ['a', 1n],
        ['b', 2n],
      ]),
      'default',
    );
    expect(parts.get('a')).toBe(333n);
    expect(parts.get('b')).toBe(667n);
    expect([...parts.values()].reduce((s, v) => s + v, 0n)).toBe(1000n);
  });

  it('puts everything on the fallback without weights', () => {
    expect(splitByWeights(500n, new Map(), 'default')).toEqual(new Map([['default', 500n]]));
    expect(splitByWeights(500n, new Map([['a', 0n]]), 'default')).toEqual(new Map([['default', 500n]]));
  });
});
