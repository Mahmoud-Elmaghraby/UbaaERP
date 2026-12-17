import { sql, type Kysely } from 'kysely';
import type { TenantDatabase } from '../../database/tenant/kysely-client';
import type { JwtAccessPayload } from '../auth/jwt-payload.type';
import { SALES_PERMISSIONS as S } from '../auth/trade-permissions';

/**
 * Reps' "own records only" (gap #61, migration 0146; Odoo's "User: Own Documents Only").
 *
 * A user is limited to their own sales records when they hold some sales work (below) but not
 * 'sales.view_all'. Their records are those of the active sales rep linked to their user
 * (sales_reps.user_id):
 *  - customers whose rep is theirs;
 *  - quotations, orders, invoices whose rep is theirs, or whose customer is theirs (collection
 *    follows the customer when a customer moves to another rep);
 *  - receipts, cheques, refunds, credit notes of their customers, and receipts they collected (gap #95);
 *  - deliveries and returns of their orders.
 * A limited user with no linked rep owns nothing. An Owner is never limited.
 *
 * Delivery-only keys don't make a user limited: a storekeeper sees every delivery of their branch.
 */
const SCOPED_WORK: string[] = [S.view, S.create, S.cancel, S.reportsView, S.ordersConfirm, S.invoicesPost, S.paymentsPost];

export interface SalesScope {
  /** The user's own sales rep; null = limited but linked to no rep, so nothing is theirs. */
  repId: string | null;
}

export function isSalesScopeLimited(permissions: readonly string[], isOwner: boolean): boolean {
  if (isOwner || permissions.includes(S.viewAll)) return false;
  return permissions.some((key) => SCOPED_WORK.includes(key));
}

/** The scope baked into the access token, or undefined for an unlimited user. */
export async function resolveSalesScope(
  db: Kysely<TenantDatabase>,
  userId: string,
  permissions: readonly string[],
  isOwner: boolean,
): Promise<SalesScope | undefined> {
  if (!isSalesScopeLimited(permissions, isOwner)) return undefined;
  return { repId: await currentRepId(db, userId) };
}

/** The active sales rep linked to a user right now (the first by code), or null. */
export async function currentRepId(db: Kysely<TenantDatabase>, userId: string): Promise<string | null> {
  const rep = await db
    .selectFrom('sales_reps')
    .select('id')
    .where('user_id', '=', userId)
    .where('is_active', '=', true)
    .orderBy('code')
    .executeTakeFirst();
  return rep?.id ?? null;
}

export function salesScopeOf(user: Pick<JwtAccessPayload, 'salesScope'> | undefined): SalesScope | null {
  return user?.salesScope ?? null;
}

/** Tables whose rows a limited user may own. */
export type OwnedTable =
  | 'customers'
  | 'quotations'
  | 'sales_orders'
  | 'sales_invoices'
  | 'payments_received'
  | 'sales_credit_notes'
  | 'customer_refunds'
  | 'financial_credit_notes'
  | 'deliveries'
  | 'sales_returns';

/**
 * FROM … and the ownership condition per table, with ${rep} bound by ownedIds. Fixed literals only
 * (never request input), so sql.raw is safe here.
 */
const OWNERSHIP: Record<OwnedTable, { from: string; owned: string }> = {
  customers: { from: 'customers d', owned: 'd.sales_rep_id = $rep' },
  quotations: { from: 'quotations d JOIN customers c ON c.id = d.customer_id', owned: 'c.sales_rep_id = $rep' },
  sales_orders: {
    from: 'sales_orders d JOIN customers c ON c.id = d.customer_id',
    owned: '(d.sales_rep_id = $rep OR c.sales_rep_id = $rep)',
  },
  sales_invoices: {
    // An invoice's customer is its order's.
    from: 'sales_invoices d JOIN sales_orders o ON o.id = d.sales_order_id JOIN customers c ON c.id = o.customer_id',
    owned: '(d.sales_rep_id = $rep OR c.sales_rep_id = $rep)',
  },
  // Gap #95: also the receipts the rep collected for another rep's customer.
  payments_received: {
    from: 'payments_received d JOIN customers c ON c.id = d.customer_id',
    owned: '(d.collected_by_rep_id = $rep OR c.sales_rep_id = $rep)',
  },
  sales_credit_notes: { from: 'sales_credit_notes d JOIN customers c ON c.id = d.customer_id', owned: 'c.sales_rep_id = $rep' },
  customer_refunds: { from: 'customer_refunds d JOIN customers c ON c.id = d.customer_id', owned: 'c.sales_rep_id = $rep' },
  financial_credit_notes: { from: 'financial_credit_notes d JOIN customers c ON c.id = d.customer_id', owned: 'c.sales_rep_id = $rep' },
  deliveries: {
    from: 'deliveries d JOIN sales_orders o ON o.id = d.sales_order_id JOIN customers c ON c.id = o.customer_id',
    owned: '(o.sales_rep_id = $rep OR c.sales_rep_id = $rep)',
  },
  sales_returns: {
    from: 'sales_returns d JOIN deliveries dl ON dl.id = d.delivery_id JOIN sales_orders o ON o.id = dl.sales_order_id JOIN customers c ON c.id = o.customer_id',
    owned: '(o.sales_rep_id = $rep OR c.sales_rep_id = $rep)',
  },
};

/** Which of `ids` (rows of `table`) the rep owns. */
export async function ownedIds(db: Kysely<TenantDatabase>, table: OwnedTable, ids: readonly string[], repId: string | null): Promise<Set<string>> {
  const unique = [...new Set(ids)];
  if (repId === null || unique.length === 0) return new Set();
  const { from, owned } = OWNERSHIP[table];
  // A condition names $rep once or twice; each occurrence becomes a bound parameter.
  const parts = owned.split('$rep');
  const condition = sql.join(
    parts.map((part, index) => (index < parts.length - 1 ? sql`${sql.raw(part)}${repId}::uuid` : sql.raw(part))),
    sql``,
  );
  const rows = await sql<{ id: string }>`
    SELECT d.id FROM ${sql.raw(from)}
    WHERE d.id = ANY(${unique}::uuid[]) AND ${condition}
  `.execute(db);
  return new Set(rows.rows.map((row) => row.id));
}

/** Whether the rep owns one row; a row that doesn't exist counts as allowed (the handler answers 404). */
export async function ownsRow(db: Kysely<TenantDatabase>, table: OwnedTable, id: string, repId: string | null): Promise<boolean> {
  if ((await ownedIds(db, table, [id], repId)).has(id)) return true;
  const exists = await sql<{ one: number }>`SELECT 1 AS one FROM ${sql.raw(table)} WHERE id = ${id}::uuid`.execute(db);
  return exists.rows.length === 0;
}
