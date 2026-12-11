import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../../../database/tenant/kysely-client';
import type { AccountingSettings } from '../../domain/accounting-settings.entity';

/**
 * Posting accounts by product category and by customer group (migrations 0135 / 0168).
 *
 * - A variant's revenue / COGS / inventory / purchase-expense account is its product's category's account, walking
 *   up parent_id until a category has one, else the accounting-settings default.
 * - A customer's receivable account is its group's account, else the default.
 *
 * Read-only lookups of configuration rows (product_categories, customer_groups) — Accounting only
 * reads them, the owning modules edit them (CLAUDE.md §2.6).
 */
export type CategoryAccountKind = 'revenue' | 'cogs' | 'inventory' | 'purchaseExpense';

export interface CategoryAccountsRow {
  id: string;
  parentId: string | null;
  revenueAccountId: string | null;
  cogsAccountId: string | null;
  inventoryAccountId: string | null;
  /** Migration 0168: service items on purchase invoices. */
  purchaseExpenseAccountId: string | null;
}

const FIELD: Record<
  CategoryAccountKind,
  keyof Pick<CategoryAccountsRow, 'revenueAccountId' | 'cogsAccountId' | 'inventoryAccountId' | 'purchaseExpenseAccountId'>
> = {
  revenue: 'revenueAccountId',
  cogs: 'cogsAccountId',
  inventory: 'inventoryAccountId',
  purchaseExpense: 'purchaseExpenseAccountId',
};

/**
 * The first account of `kind` set on the category or one of its ancestors; null = none (use the
 * default). A cycle in the tree (refused by the inventory service, but never trusted here) stops.
 */
export function categoryAccount(
  categoryId: string | null,
  categories: ReadonlyMap<string, CategoryAccountsRow>,
  kind: CategoryAccountKind,
): string | null {
  const seen = new Set<string>();
  let cursor = categoryId;
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const row = categories.get(cursor);
    if (!row) return null;
    const accountId = row[FIELD[kind]];
    if (accountId) return accountId;
    cursor = row.parentId;
  }
  return null;
}

export interface VariantAccountResolver {
  /** The variant's account of `kind`: its category chain's, else `fallback` (the settings default). */
  accountFor(productVariantId: string | null | undefined, kind: CategoryAccountKind, fallback: string): string;
  /** Whether any category account of `kind` applies to at least one of the loaded variants. */
  hasCategoryAccounts(kind: CategoryAccountKind): boolean;
}

/** Pure part of loadVariantAccounts (unit-tested). */
export function buildVariantAccountResolver(
  categoryByVariant: ReadonlyMap<string, string | null>,
  categories: ReadonlyMap<string, CategoryAccountsRow>,
): VariantAccountResolver {
  const cache = new Map<string, string | null>();
  const resolve = (variantId: string, kind: CategoryAccountKind): string | null => {
    const key = `${kind}:${variantId}`;
    if (!cache.has(key)) cache.set(key, categoryAccount(categoryByVariant.get(variantId) ?? null, categories, kind));
    return cache.get(key)!;
  };
  return {
    accountFor: (variantId, kind, fallback) => (variantId ? resolve(variantId, kind) : null) ?? fallback,
    hasCategoryAccounts: (kind) => [...categoryByVariant.keys()].some((variantId) => resolve(variantId, kind) !== null),
  };
}

/** Category accounts of the given variants (one query for the variants, one for the category tree). */
export async function loadVariantAccounts(
  db: Kysely<TenantDatabase>,
  productVariantIds: readonly (string | null | undefined)[],
): Promise<VariantAccountResolver> {
  const ids = [...new Set(productVariantIds.filter((id): id is string => !!id))];
  if (ids.length === 0) return buildVariantAccountResolver(new Map(), new Map());
  const variants = await db
    .selectFrom('product_variants as v')
    .innerJoin('products as p', 'p.id', 'v.product_id')
    .select(['v.id', 'p.category_id'])
    .where('v.id', 'in', ids)
    .execute();
  const categoryByVariant = new Map(variants.map((v) => [v.id, v.category_id]));
  if (![...categoryByVariant.values()].some(Boolean)) return buildVariantAccountResolver(categoryByVariant, new Map());
  return buildVariantAccountResolver(categoryByVariant, await loadCategoryTree(db));
}

async function loadCategoryTree(db: Kysely<TenantDatabase>): Promise<Map<string, CategoryAccountsRow>> {
  const rows = await db
    .selectFrom('product_categories')
    .select(['id', 'parent_id', 'revenue_account_id', 'cogs_account_id', 'inventory_account_id', 'purchase_expense_account_id'])
    .execute();
  return new Map(
    rows.map((r) => [
      r.id,
      {
        id: r.id,
        parentId: r.parent_id,
        revenueAccountId: r.revenue_account_id ?? null,
        cogsAccountId: r.cogs_account_id ?? null,
        inventoryAccountId: r.inventory_account_id ?? null,
        purchaseExpenseAccountId: r.purchase_expense_account_id ?? null,
      },
    ]),
  );
}

/**
 * The account a purchase invoice line was debited to (migration 0168): its own, else its item category's purchase
 * expense account, else `fallback` (the purchase-expense default). A landed cost made from that line credits it
 * (migration 0169), so the bill and the cost net out.
 */
export async function purchaseLineExpenseAccount(
  db: Kysely<TenantDatabase>,
  purchaseInvoiceLineId: string,
  fallback: string | null,
): Promise<string | null> {
  const row = await db
    .selectFrom('purchase_invoice_lines')
    .select(['expense_account_id', 'product_variant_id'])
    .where('id', '=', purchaseInvoiceLineId)
    .executeTakeFirst();
  if (!row) return fallback;
  if (row.expense_account_id) return row.expense_account_id;
  const categories = await loadVariantAccounts(db, [row.product_variant_id]);
  return categories.accountFor(row.product_variant_id, 'purchaseExpense', '') || fallback;
}

/** The customer's receivable account: its group's, else `fallback` (the settings default). */
export async function receivableAccountFor(
  db: Kysely<TenantDatabase>,
  customerId: string | null | undefined,
  fallback: string,
): Promise<string> {
  if (!customerId) return fallback;
  const row = await db
    .selectFrom('customers as c')
    .leftJoin('customer_groups as g', 'g.id', 'c.customer_group_id')
    .select('g.receivable_account_id')
    .where('c.id', '=', customerId)
    .executeTakeFirst();
  return row?.receivable_account_id ?? fallback;
}

/** The customer of a sales invoice (through its sales order). */
export async function invoiceCustomerId(
  db: Kysely<TenantDatabase>,
  invoiceId: string,
  salesOrderId?: string | null,
): Promise<string | null> {
  const row = salesOrderId
    ? await db.selectFrom('sales_orders').select('customer_id').where('id', '=', salesOrderId).executeTakeFirst()
    : await db
        .selectFrom('sales_invoices as si')
        .innerJoin('sales_orders as so', 'so.id', 'si.sales_order_id')
        .select('so.customer_id')
        .where('si.id', '=', invoiceId)
        .executeTakeFirst();
  return row?.customer_id ?? null;
}

/** The customer of a receipt (cheque events, and receipts from before customerId was in the metadata). */
export async function paymentCustomerId(db: Kysely<TenantDatabase>, paymentId: string): Promise<string | null> {
  const row = await db.selectFrom('payments_received').select('customer_id').where('id', '=', paymentId).executeTakeFirst();
  return row?.customer_id ?? null;
}

/** The customer of a refund. */
export async function refundCustomerId(db: Kysely<TenantDatabase>, refundId: string): Promise<string | null> {
  const row = await db.selectFrom('customer_refunds').select('customer_id').where('id', '=', refundId).executeTakeFirst();
  return row?.customer_id ?? null;
}

/** Every inventory account in use: the default and every category's own (distinct, default first). */
export async function inventoryAccountsInUse(db: Kysely<TenantDatabase>, settings: Pick<AccountingSettings, 'inventoryAccountId'>): Promise<string[]> {
  const rows = await db
    .selectFrom('product_categories')
    .select('inventory_account_id')
    .distinct()
    .where('inventory_account_id', 'is not', null)
    .execute();
  return distinct([settings.inventoryAccountId, ...rows.map((r) => r.inventory_account_id)]);
}

/** Every receivable account in use: the default and every customer group's own (distinct, default first). */
export async function receivableAccountsInUse(
  db: Kysely<TenantDatabase>,
  settings: Pick<AccountingSettings, 'accountsReceivableAccountId'>,
): Promise<string[]> {
  const rows = await db
    .selectFrom('customer_groups')
    .select('receivable_account_id')
    .distinct()
    .where('receivable_account_id', 'is not', null)
    .execute();
  return distinct([settings.accountsReceivableAccountId, ...rows.map((r) => r.receivable_account_id)]);
}

function distinct(ids: (string | null | undefined)[]): string[] {
  return [...new Set(ids.filter((id): id is string => !!id))];
}

/**
 * Splits `total` over keys in proportion to `weights` (minor units), so per-account lines add up
 * exactly to the total: each share is floored, the leftover goes to the heaviest key. Zero / no
 * weights → everything on `fallbackKey`.
 */
export function splitByWeights(total: bigint, weights: ReadonlyMap<string, bigint>, fallbackKey: string): Map<string, bigint> {
  const out = new Map<string, bigint>();
  let weightSum = 0n;
  for (const weight of weights.values()) weightSum += weight;
  if (weightSum === 0n || weights.size === 0) {
    out.set(fallbackKey, total);
    return out;
  }
  let assigned = 0n;
  let heaviest: string | null = null;
  let heaviestWeight: bigint | null = null;
  for (const [key, weight] of weights) {
    const share = (total * weight) / weightSum;
    out.set(key, share);
    assigned += share;
    if (heaviestWeight === null || weight > heaviestWeight) {
      heaviest = key;
      heaviestWeight = weight;
    }
  }
  if (assigned !== total && heaviest !== null) out.set(heaviest, out.get(heaviest)! + (total - assigned));
  return out;
}
