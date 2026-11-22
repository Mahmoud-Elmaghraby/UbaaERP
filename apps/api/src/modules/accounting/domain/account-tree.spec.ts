import {
  accountLevel,
  ancestorsAndSelf,
  indexById,
  isCostOfSalesAccount,
  leafDescendants,
  rollUpTarget,
} from './account-tree';

type A = { id: string; parentId: string | null; isGroup: boolean; accountType: 'expense' | 'revenue'; isCostOfSales: boolean };
const a = (id: string, parentId: string | null, isGroup: boolean, extra: Partial<A> = {}): A => ({
  id,
  parentId,
  isGroup,
  accountType: 'expense',
  isCostOfSales: false,
  ...extra,
});

// 5 (root) → 51 (group) → 511, 512 (leaves); 5 → 52 (leaf)
const tree = [
  a('5', null, true),
  a('51', '5', true, { isCostOfSales: true }),
  a('511', '51', false),
  a('512', '51', false),
  a('52', '5', false),
  a('4', null, true, { accountType: 'revenue' }),
  a('41', '4', false, { accountType: 'revenue', isCostOfSales: true }),
];
const byId = indexById(tree);

describe('account-tree', () => {
  it('computes the level from the root', () => {
    expect(accountLevel(byId.get('5')!, byId)).toBe(1);
    expect(accountLevel(byId.get('51')!, byId)).toBe(2);
    expect(accountLevel(byId.get('511')!, byId)).toBe(3);
  });

  it('lists ancestors from the account up', () => {
    expect(ancestorsAndSelf(byId.get('512')!, byId).map((x) => x.id)).toEqual(['512', '51', '5']);
  });

  it('a group ledger covers every leaf under it; a leaf covers itself', () => {
    expect(leafDescendants(tree, '5').map((x) => x.id).sort()).toEqual(['511', '512', '52']);
    expect(leafDescendants(tree, '52').map((x) => x.id)).toEqual(['52']);
    expect(leafDescendants(tree, 'missing')).toEqual([]);
  });

  it('rolls a leaf into its ancestor at the level, or keeps a shallower leaf', () => {
    expect(rollUpTarget(byId.get('511')!, 2, byId).id).toBe('51');
    expect(rollUpTarget(byId.get('511')!, 1, byId).id).toBe('5');
    expect(rollUpTarget(byId.get('511')!, 3, byId).id).toBe('511');
    expect(rollUpTarget(byId.get('52')!, 3, byId).id).toBe('52');
  });

  it('cost of sales follows a flagged group and only applies to expense accounts', () => {
    expect(isCostOfSalesAccount(byId.get('511')!, byId)).toBe(true);
    expect(isCostOfSalesAccount(byId.get('52')!, byId)).toBe(false);
    expect(isCostOfSalesAccount(byId.get('41')!, byId)).toBe(false);
  });

  it('survives a parent cycle without looping', () => {
    const cyc = [a('x', 'y', true), a('y', 'x', true)];
    const map = indexById(cyc);
    expect(accountLevel(map.get('x')!, map)).toBe(2);
    expect(leafDescendants(cyc, 'x')).toEqual([]);
  });
});
