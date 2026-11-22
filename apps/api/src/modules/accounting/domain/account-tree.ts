import type { ChartOfAccount } from './chart-of-account.entity';

/**
 * Pure helpers over the chart-of-accounts tree, used by the reports (general ledger of a group
 * account, trial balance rolled up to a level, cost of sales for gross profit). The tree is small
 * (hundreds of accounts at most), so the reports load it once and walk it in memory.
 */

type TreeAccount = Pick<ChartOfAccount, 'id' | 'parentId' | 'isGroup'>;

export function indexById<T extends { id: string }>(accounts: T[]): Map<string, T> {
  return new Map(accounts.map((a) => [a.id, a]));
}

/** 1 for a root account, 2 for its children, and so on. A broken parent link counts as a root. */
export function accountLevel(account: TreeAccount, byId: Map<string, TreeAccount>): number {
  let level = 1;
  let parentId = account.parentId;
  const seen = new Set<string>([account.id]);
  while (parentId && !seen.has(parentId)) {
    const parent = byId.get(parentId);
    if (!parent) break;
    seen.add(parentId);
    level += 1;
    parentId = parent.parentId;
  }
  return level;
}

/** The account itself, then its parent, up to the root. */
export function ancestorsAndSelf<T extends TreeAccount>(account: T, byId: Map<string, T>): T[] {
  const chain: T[] = [account];
  const seen = new Set<string>([account.id]);
  let parentId = account.parentId;
  while (parentId && !seen.has(parentId)) {
    const parent = byId.get(parentId);
    if (!parent) break;
    chain.push(parent);
    seen.add(parentId);
    parentId = parent.parentId;
  }
  return chain;
}

/** Every leaf (postable) account at or under rootId — the account itself when it is a leaf. */
export function leafDescendants<T extends TreeAccount>(accounts: T[], rootId: string): T[] {
  const children = new Map<string, T[]>();
  for (const account of accounts) {
    if (!account.parentId) continue;
    const list = children.get(account.parentId) ?? [];
    list.push(account);
    children.set(account.parentId, list);
  }
  const root = accounts.find((a) => a.id === rootId);
  if (!root) return [];
  const leaves: T[] = [];
  const stack: T[] = [root];
  const seen = new Set<string>();
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (seen.has(current.id)) continue;
    seen.add(current.id);
    if (!current.isGroup) leaves.push(current);
    stack.push(...(children.get(current.id) ?? []));
  }
  return leaves;
}

/**
 * The account a leaf rolls up into when a report is shown to `level`: its ancestor at that
 * level, or the leaf itself when it sits at or above that level.
 */
export function rollUpTarget<T extends TreeAccount>(leaf: T, level: number, byId: Map<string, T>): T {
  const chain = ancestorsAndSelf(leaf, byId); // [self, parent, …, root]
  const depth = chain.length; // the leaf's own level
  if (depth <= level) return leaf;
  return chain[depth - level];
}

/** Cost of sales: an expense account flagged itself, or under a flagged group. */
export function isCostOfSalesAccount(
  account: Pick<ChartOfAccount, 'id' | 'parentId' | 'isGroup' | 'accountType' | 'isCostOfSales'>,
  byId: Map<string, Pick<ChartOfAccount, 'id' | 'parentId' | 'isGroup' | 'isCostOfSales'>>,
): boolean {
  if (account.accountType !== 'expense') return false;
  return ancestorsAndSelf(account, byId).some((a) => a.isCostOfSales);
}
