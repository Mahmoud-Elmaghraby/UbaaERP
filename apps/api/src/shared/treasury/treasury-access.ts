import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../database/tenant/kysely-client';
import { OWNER_ROLE_ID } from '../../database/tenant/well-known-ids';
import { BusinessRuleError } from '../errors/domain-errors';
import { entityNotFound } from '../errors/entity-errors';

/**
 * Who may move money through which treasury (migration 0155, gaps #97 / #101 / #104 — owner's decisions
 * 2026-11-29). Read-only configuration lookups any module may use, like branch-resolver (CLAUDE.md §2.6).
 *
 * - 'deposit'  — money comes in: a customer receipt, a collected cheque, an income voucher, a POS shift's drawer.
 * - 'withdraw' — money goes out: a supplier payment, a refund, an expense voucher, the source of a transfer,
 *                a salary or loan payout.
 * The destination of a transfer needs no right on it: any branch may send cash to HQ (gap #102).
 *
 * A user with user_treasury_access rows may use only those treasuries, each for the rights ticked
 * (Daftra: Deposit / Withdraw per treasury; Qoyod: the accounts a user may pay from / collect into). A user
 * without rows may use every treasury of their branches. An Owner and system actions are never limited.
 */
export type TreasuryDirection = 'deposit' | 'withdraw';

export interface TreasuryAccess {
  /** Owner or a system action: every treasury, every right. */
  unrestricted: boolean;
  /** Explicit rows (null → no rows: every treasury of the user's branches). */
  rights: Map<string, { deposit: boolean; withdraw: boolean }> | null;
  /** user_branch_access (empty → every branch). */
  branchIds: string[];
  defaultTreasuryId: string | null;
}

const UNRESTRICTED: TreasuryAccess = { unrestricted: true, rights: null, branchIds: [], defaultTreasuryId: null };

export async function treasuryAccessOf(db: Kysely<TenantDatabase>, userId: string | null | undefined): Promise<TreasuryAccess> {
  if (!userId) return UNRESTRICTED;
  const user = await db.selectFrom('users').select(['role_id', 'default_treasury_id']).where('id', '=', userId).executeTakeFirst();
  if (!user) return UNRESTRICTED;
  if (user.role_id === OWNER_ROLE_ID) return { ...UNRESTRICTED, defaultTreasuryId: user.default_treasury_id };
  const [rows, branches] = await Promise.all([
    db.selectFrom('user_treasury_access').select(['treasury_id', 'can_deposit', 'can_withdraw']).where('user_id', '=', userId).execute(),
    db.selectFrom('user_branch_access').select('branch_id').where('user_id', '=', userId).execute(),
  ]);
  return {
    unrestricted: false,
    rights: rows.length ? new Map(rows.map((r) => [r.treasury_id, { deposit: r.can_deposit, withdraw: r.can_withdraw }])) : null,
    branchIds: branches.map((b) => b.branch_id),
    defaultTreasuryId: user.default_treasury_id,
  };
}

/** Pure check (exported for its unit test): may this user move money in `direction` through the treasury? */
export function canUseTreasury(
  access: TreasuryAccess,
  treasury: { id: string; branchId: string },
  direction: TreasuryDirection | 'any',
): boolean {
  if (access.unrestricted) return true;
  if (access.branchIds.length > 0 && !access.branchIds.includes(treasury.branchId)) return false;
  if (!access.rights) return true;
  const right = access.rights.get(treasury.id);
  if (!right) return false;
  return direction === 'any' ? right.deposit || right.withdraw : right[direction];
}

/** Refuses (TREASURY.ACCESS_DENIED) when the user may not move money in `direction` through the treasury. */
export async function assertTreasuryAccess(
  db: Kysely<TenantDatabase>,
  userId: string | null | undefined,
  treasuryId: string,
  direction: TreasuryDirection,
): Promise<void> {
  const access = await treasuryAccessOf(db, userId);
  if (access.unrestricted) return;
  const treasury = await db.selectFrom('treasuries').select(['id', 'name', 'branch_id']).where('id', '=', treasuryId).executeTakeFirst();
  if (!treasury) throw entityNotFound('TREASURY', treasuryId);
  if (!canUseTreasury(access, { id: treasury.id, branchId: treasury.branch_id }, direction)) {
    throw new BusinessRuleError(`You may not ${direction} through treasury "${treasury.name}".`, {
      code: direction === 'deposit' ? 'TREASURY.DEPOSIT_DENIED' : 'TREASURY.WITHDRAW_DENIED',
      params: { name: treasury.name },
    });
  }
}

/**
 * The default treasury of a kind for a document (gap #101): the user's own default box (any kind, e.g. a
 * rep's custody — cash documents only), else the document branch's default of that kind, else any box of
 * that kind in the branch, else the main branch's default — skipping boxes the user may not use for
 * `direction`. The branch is the document's, else the user's only branch.
 */
export async function findDefaultTreasuryId(
  db: Kysely<TenantDatabase>,
  input: { kind: 'cash' | 'bank'; currency: string; branchId?: string | null; userId?: string | null; direction?: TreasuryDirection },
): Promise<string | null> {
  const access = await treasuryAccessOf(db, input.userId);
  const direction = input.direction ?? 'any';
  const branchId = input.branchId ?? (access.branchIds.length === 1 ? access.branchIds[0]! : null);
  const rows = await db
    .selectFrom('treasuries as t')
    .innerJoin('branches as b', 'b.id', 't.branch_id')
    .select(['t.id', 't.kind', 't.branch_id', 't.is_default', 'b.is_main'])
    .where('t.currency', '=', input.currency)
    .where('t.is_active', '=', true)
    .orderBy('t.created_at')
    .execute();
  const usable = rows.filter((r) => canUseTreasury(access, { id: r.id, branchId: r.branch_id }, direction));
  if (input.kind === 'cash' && access.defaultTreasuryId) {
    const own = usable.find((r) => r.id === access.defaultTreasuryId);
    if (own && (!branchId || own.branch_id === branchId)) return own.id;
  }
  const ofKind = usable.filter((r) => r.kind === input.kind);
  const rank = (r: (typeof ofKind)[number]) =>
    (branchId && r.branch_id === branchId ? 0 : 4) + (r.is_default ? 0 : 2) + (r.is_main ? 0 : 1);
  const best = [...ofKind].sort((a, b) => rank(a) - rank(b))[0];
  return best?.id ?? null;
}
