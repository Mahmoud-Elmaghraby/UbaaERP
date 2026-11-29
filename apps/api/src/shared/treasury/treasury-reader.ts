import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../database/tenant/kysely-client';
import { BusinessRuleError } from '../errors/domain-errors';
import { assertTreasuryAccess, findDefaultTreasuryId, type TreasuryDirection } from './treasury-access';

/**
 * Read access to treasuries (cash boxes, banks, e-wallets — the Treasury
 * module's table) for the modules whose documents move money: a customer
 * receipt, a supplier payment, a POS session. Validation only; nothing here
 * writes. (Replaces the bank-account reader of migration 0089.)
 */
export type TreasuryKind = 'cash' | 'bank' | 'wallet' | 'custody';

export interface TreasuryRef {
  id: string;
  code: string;
  name: string;
  kind: TreasuryKind;
  currency: string;
  isActive: boolean;
  chartOfAccountId: string | null;
  /** Custody (migration 0138): the employee holding it. */
  employeeId: string | null;
}

export async function findTreasury(db: Kysely<TenantDatabase>, id: string): Promise<TreasuryRef | null> {
  const row = await db
    .selectFrom('treasuries')
    .select(['id', 'code', 'name', 'kind', 'currency', 'is_active', 'chart_of_account_id', 'employee_id'])
    .where('id', '=', id)
    .executeTakeFirst();
  return row
    ? {
        id: row.id,
        code: row.code,
        name: row.name,
        kind: row.kind as TreasuryKind,
        currency: row.currency,
        isActive: row.is_active,
        chartOfAccountId: row.chart_of_account_id,
        employeeId: row.employee_id,
      }
    : null;
}

/**
 * The treasury a receipt / payment goes through: the chosen one (must exist, be active, hold the
 * document's currency and — when the acting user is known — be one they may use for `direction`, gap
 * #104), else — for cash — the default cash box of the user / the document's branch (gap #101). A
 * non-cash document without one stays null (Accounting then uses the default bank mapping, as before
 * treasuries existed).
 */
export async function resolvePaymentTreasury(
  db: Kysely<TenantDatabase>,
  input: {
    treasuryId?: string | null;
    paymentMethod: string;
    currency: string;
    /** The acting user; absent for system-made documents (never limited). */
    userId?: string | null;
    direction?: TreasuryDirection;
    /** The document's branch, when known before the treasury (POS shift, a chosen branch). */
    branchId?: string | null;
  },
): Promise<string | null> {
  if (input.treasuryId) {
    const treasury = await findTreasury(db, input.treasuryId);
    if (!treasury || !treasury.isActive) {
      throw new BusinessRuleError(`Treasury "${input.treasuryId}" does not exist or is inactive.`, {
        code: 'PAYMENT.TREASURY_UNUSABLE',
      });
    }
    if (treasury.currency !== input.currency) {
      throw new BusinessRuleError(
        `Treasury "${treasury.name}" holds ${treasury.currency}, but the document is in ${input.currency}.`,
        { code: 'PAYMENT.TREASURY_CURRENCY', params: { name: treasury.name, treasuryCurrency: treasury.currency, currency: input.currency } },
      );
    }
    if (input.direction) await assertTreasuryAccess(db, input.userId, treasury.id, input.direction);
    return treasury.id;
  }
  if (input.paymentMethod !== 'cash') return null;
  return findDefaultTreasuryId(db, {
    kind: 'cash',
    currency: input.currency,
    branchId: input.branchId,
    userId: input.userId,
    direction: input.direction,
  });
}
