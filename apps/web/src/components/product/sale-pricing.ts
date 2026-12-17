import type { PriceListDto, ProductVariantLookupDto } from '@erp-platform/contracts';
import { buildPricer } from '@erp-platform/shared-kernel';

import { minorUnitsToDecimalString } from '../../lib/money';

/**
 * The ONE place in the web that decides a document line's default price —
 * sales (quotations, sales orders, invoices, POS) and purchases (orders,
 * direct invoices, with supplier price lists). The rules themselves live in
 * @erp-platform/shared-kernel (buildPricer), so the API prices storefront
 * orders and the integration price feed exactly the same way: fixed list
 * price per variant then per product at the highest quantity break reached,
 * else the category %, else the list's general %, on the normal price in the
 * line's unit. This wrapper only turns minor units into editable decimal text.
 * Null = leave the price to the user.
 */
export type SalePricer = (
  variant: ProductVariantLookupDto | undefined,
  unitOfMeasureId: string | null | undefined,
  quantity: string,
) => string | null;

/** `priceKind` picks the normal price lists fall back to: sale price (sales lists) or purchase price (supplier lists). */
export function buildSalePricer(
  list: PriceListDto | null | undefined,
  currency: string,
  priceKind: 'sale' | 'purchase' = 'sale',
  /** The document's date (YYYY-MM-DD): list and offer dates (gap #92); default today. */
  date?: string | null,
): SalePricer {
  const pricer = buildPricer(list, currency, priceKind, { date });
  return (variant, unitId, quantity) => {
    const minor = pricer(variant, unitId, quantity);
    return minor === null ? null : minorUnitsToDecimalString(minor);
  };
}

interface PricedLine {
  productVariantId: string | undefined;
  unitOfMeasureId: string | null;
  quantity: string;
  unitPrice: string;
}

/**
 * A line's price after its quantity, unit or price list changed: re-priced
 * only while it still holds the price the old context would have given
 * (or is empty) — a price the user typed is never overwritten.
 */
export function repricedValue(
  line: PricedLine,
  variants: ReadonlyMap<string, ProductVariantLookupDto>,
  before: { pricer: SalePricer; quantity?: string; unitOfMeasureId?: string | null },
  after: SalePricer,
  next: { quantity?: string; unitOfMeasureId?: string | null } = {},
): string | null {
  const variant = line.productVariantId ? variants.get(line.productVariantId) : undefined;
  if (!variant) return null;
  const oldPrice = before.pricer(variant, before.unitOfMeasureId ?? line.unitOfMeasureId, before.quantity ?? line.quantity);
  const current = line.unitPrice.trim();
  if (current !== '' && current !== oldPrice) return null;
  const newPrice = after(variant, next.unitOfMeasureId ?? line.unitOfMeasureId, next.quantity ?? line.quantity);
  return newPrice !== null && newPrice !== current ? newPrice : null;
}

/** Re-prices every auto-priced line when the document's price list changes. */
export function repriceLines<T extends PricedLine>(
  lines: T[],
  variants: ReadonlyMap<string, ProductVariantLookupDto>,
  before: SalePricer,
  after: SalePricer,
): T[] {
  let changed = false;
  const result = lines.map((line) => {
    const price = repricedValue(line, variants, { pricer: before }, after);
    if (price === null) return line;
    changed = true;
    return { ...line, unitPrice: price };
  });
  return changed ? result : lines;
}
