import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../database/tenant/kysely-client';
import { assertDocumentDate } from './document-date-guard';

/**
 * Checks the date of a document that moves stock, before anything is recorded:
 *  - not in the future, unless the settings hub allows future-dated documents
 *    ('documents.allowFutureDates');
 *  - not inside a closed accounting period (see assertDocumentDate — the shared guard every
 *    posting runs).
 * A missing date means "today" and is checked as such.
 */
export async function assertStockDocumentDate(
  db: Kysely<TenantDatabase>,
  date: string | null | undefined,
): Promise<void> {
  await assertDocumentDate(db, date, { future: true });
}

/**
 * Items that already went out of stock (sales, write-offs) on a date after `date` — what a stock
 * document dated `date` arrives "behind". Its cost can't reach those movements (weighted average
 * runs in recording order), so the screens warn before posting it.
 */
export async function laterOutgoingMovements(
  db: Kysely<TenantDatabase>,
  date: string,
  productVariantIds: readonly string[],
): Promise<{ productVariantId: string; count: number; lastDate: string }[]> {
  if (productVariantIds.length === 0) return [];
  const rows = await db
    .selectFrom('stock_movements')
    .select((eb) => [
      'product_variant_id',
      eb.fn.countAll<string>().as('count'),
      eb.fn.max('movement_date').as('last_date'),
    ])
    .where('product_variant_id', 'in', [...new Set(productVariantIds)])
    .where('movement_type', 'in', ['out', 'adjustment_decrease'])
    .where('movement_date', '>', date)
    .groupBy('product_variant_id')
    .execute();
  return rows.map((row) => ({
    productVariantId: row.product_variant_id,
    count: Number(row.count),
    lastDate: String(row.last_date),
  }));
}
