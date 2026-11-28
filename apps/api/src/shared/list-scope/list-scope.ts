import { sql, type Kysely, type RawBuilder } from 'kysely';
import type { TenantDatabase } from '../../database/tenant/kysely-client';
import type { JwtAccessPayload } from '../auth/jwt-payload.type';
import { allowedBranchIds } from '../branches/branch-access.interceptor';
import { mainBranchId } from '../branches/branch-resolver';
import { salesScopeOf } from '../sales-scope/sales-scope';

/**
 * Who may see which rows of a server-paged list (gap #59). BranchAccessInterceptor and SalesScopeInterceptor trim
 * plain arrays after the handler; a page isn't an array, and trimming after paging would break the page and its
 * totals — so a paged list applies the same rules inside its SQL, from this scope.
 */
export interface ListScope {
  /** The user's branches; null = every branch. */
  branchIds: string[] | null;
  /** Documents with no branch belong to the main branch (migration 0130). */
  mainBranchId: string | null;
  /** Reps' own records (migration 0146): undefined = not limited; null = limited with no rep (sees nothing). */
  salesRepId?: string | null;
}

export async function listScopeOf(db: Kysely<TenantDatabase>, user: JwtAccessPayload | undefined): Promise<ListScope> {
  const branchIds = allowedBranchIds(user);
  const sales = salesScopeOf(user);
  return {
    branchIds,
    mainBranchId: branchIds ? await mainBranchId(db) : null,
    ...(sales ? { salesRepId: sales.repId } : {}),
  };
}

/** `<branchColumn>` (NULL = the main branch) is one of the user's branches; TRUE when not branch-limited. */
export function branchCondition(scope: ListScope, branchColumn: string): RawBuilder<boolean> {
  if (!scope.branchIds) return sql<boolean>`TRUE`;
  return sql<boolean>`COALESCE(${sql.raw(branchColumn)}, ${scope.mainBranchId}::uuid) = ANY(${scope.branchIds}::uuid[])`;
}

/**
 * The document is the user's own: on their rep, or of a customer on their rep (the same rule as sales-scope.ts).
 * TRUE when not limited; FALSE when limited with no rep.
 */
export function ownRecordsCondition(scope: ListScope, docRepColumn: string | null, customerRepColumn: string): RawBuilder<boolean> {
  if (scope.salesRepId === undefined) return sql<boolean>`TRUE`;
  if (scope.salesRepId === null) return sql<boolean>`FALSE`;
  const rep = scope.salesRepId;
  return docRepColumn
    ? sql<boolean>`(${sql.raw(docRepColumn)} = ${rep}::uuid OR ${sql.raw(customerRepColumn)} = ${rep}::uuid)`
    : sql<boolean>`${sql.raw(customerRepColumn)} = ${rep}::uuid`;
}
