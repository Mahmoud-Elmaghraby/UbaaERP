/**
 * The ONE set of rules for a document line's default price, shared by the web
 * (every sales / purchase line editor, POS) and the API (integration price
 * feed, storefront orders). Pure: no I/O, no floats for money — amounts are
 * integer minor-unit strings and every product is exact BigInt arithmetic
 * (CLAUDE.md §2.5).
 *
 * Without a price list: the item's normal price in the line's unit (the
 * unit's own price, else the base price × the unit's factor). With an active
 * list in the document's currency, in this order:
 *   1. the list's fixed price for this variant, at the highest quantity
 *      break the line reaches;
 *   2. the list's fixed price for the whole product (any variant), same rule;
 *   3. the % of the variant's category (categoryAdjust is already resolved to
 *      the nearest parent with a rule);
 *   4. the list's general % on the normal price (− discount, + markup);
 *   5. the normal price.
 * Steps 1–2 first look for a price given for the line's own unit (a carton at
 * its own price, gap #92) — its breaks counted in that unit — then for the
 * base-unit price, whose breaks are in base units and which a line in a
 * carton converts through the unit's factor. Within each, a dated offer in
 * force on the document's date wins over the undated price. A list whose own
 * dates don't cover the document's date is ignored, as is an item whose dates
 * don't. Null = no price (leave it to the user).
 */

export interface PricingMoney {
  amountMinorUnits: string;
  currency: string;
}

export interface PricingUnit {
  unitOfMeasureId: string;
  /** Base units in one of this unit. */
  factor: number | string;
  salePrice: PricingMoney | null;
  purchasePrice: PricingMoney | null;
}

export interface PricingVariant {
  id: string;
  productId: string;
  categoryId: string | null;
  salePrice: PricingMoney | null;
  purchasePrice: PricingMoney | null;
  units: readonly PricingUnit[];
}

export interface PricingListItem {
  productId: string;
  productVariantId: string | null;
  /** The unit this price is for (gap #92); null / absent = the base unit. */
  unitOfMeasureId?: string | null;
  /** Inclusive YYYY-MM-DD; null / absent = open. */
  validFrom?: string | null;
  validTo?: string | null;
  /** Decimal text, base units. */
  minQuantity: string;
  priceAmountMinorUnits: string;
}

export interface PricingList {
  isActive: boolean;
  currency: string;
  /** Signed %, decimal text ("-12.5", "15"). */
  adjustPercent?: string;
  /** categoryId → signed % already resolved through the category tree. */
  categoryAdjust?: Record<string, string> | null;
  items: readonly PricingListItem[];
  /** The whole list applies only between these dates (inclusive YYYY-MM-DD); null / absent = open. */
  validFrom?: string | null;
  validTo?: string | null;
}

export interface PricerOptions {
  /** The document's date (YYYY-MM-DD) list and item dates are checked against; default today (local). */
  date?: string | null;
}

export type PriceKind = 'sale' | 'purchase';

/** Minor-unit price for (variant, unit, quantity), or null. */
export type Pricer = (
  variant: PricingVariant | undefined,
  unitOfMeasureId: string | null | undefined,
  quantity: string,
) => string | null;

// ── exact decimals ───────────────────────────────────────────────────────

/** value / 10^scale, non-negative. */
interface Decimal {
  value: bigint;
  scale: number;
}

function parseDecimal(text: string): Decimal | null {
  const match = /^(\d*)(?:\.(\d*))?$/.exec(text.trim());
  if (!match || (match[1] === '' && !match[2])) return null;
  const whole = match[1] || '0';
  const fraction = match[2] ?? '';
  return { value: BigInt(whole + fraction), scale: fraction.length };
}

/** A JS number as plain decimal text (no exponent): 12 → "12", 0.25 → "0.25". */
function numberText(value: number): string {
  const text = String(value);
  if (!/e/i.test(text)) return text;
  return value.toFixed(20).replace(/\.?0+$/, '');
}

function factorDecimal(factor: number | string | undefined): Decimal {
  if (factor === undefined) return { value: 1n, scale: 0 };
  return parseDecimal(typeof factor === 'number' ? numberText(factor) : factor) ?? { value: 1n, scale: 0 };
}

function times(a: Decimal, b: Decimal): Decimal {
  return { value: a.value * b.value, scale: a.scale + b.scale };
}

function compare(a: Decimal, b: Decimal): number {
  const scale = Math.max(a.scale, b.scale);
  const left = a.value * 10n ** BigInt(scale - a.scale);
  const right = b.value * 10n ** BigInt(scale - b.scale);
  return left === right ? 0 : left > right ? 1 : -1;
}

/** Minor units × an exact decimal, rounded half away from zero to a whole minor unit. */
function multiply(amountMinorUnits: string, by: Decimal): string {
  const product = BigInt(amountMinorUnits) * by.value;
  const scale = 10n ** BigInt(by.scale);
  const negative = product < 0n;
  const magnitude = negative ? -product : product;
  const rounded = (magnitude + scale / 2n) / scale;
  return (negative ? -rounded : rounded).toString();
}

/** Line quantity as typed: "," accepted as the decimal mark; empty, invalid or ≤ 0 counts as one unit. */
function lineQuantity(text: string): Decimal {
  const parsed = parseDecimal(String(text ?? '').replace(',', '.'));
  return parsed && parsed.value > 0n ? parsed : { value: 1n, scale: 0 };
}

// ── rules ────────────────────────────────────────────────────────────────

/**
 * (100 + percent) / 100 as exact decimal text ("-12.5" → "0.8750", "15" → "1.1500");
 * null = no change; "0" when the discount is 100% or more.
 */
export function adjustFactor(adjustPercent: string | undefined | null): string | null {
  const text = (adjustPercent || '0').trim();
  const negative = text.startsWith('-');
  const parsed = parseDecimal(negative ? text.slice(1) : text);
  if (!parsed) throw new Error(`Invalid percent: "${adjustPercent}"`);
  if (parsed.scale > 2) throw new Error(`A percent has at most 2 decimals: "${adjustPercent}"`);
  const basis = parsed.value * 10n ** BigInt(2 - parsed.scale) * (negative ? -1n : 1n); // percent × 100
  if (basis === 0n) return null;
  const keep = 10000n + basis;
  if (keep <= 0n) return '0';
  return `${keep / 10000n}.${(keep % 10000n).toString().padStart(4, '0')}`;
}

/** The product unit a line is in (undefined = the base unit). */
export function findPricingUnit<U extends PricingUnit>(
  variant: { units: readonly U[] } | undefined,
  unitOfMeasureId: string | null | undefined,
): U | undefined {
  return unitOfMeasureId ? variant?.units.find((unit) => unit.unitOfMeasureId === unitOfMeasureId) : undefined;
}

/**
 * The item's normal price in a unit, in minor units: the unit's own price when
 * set (and in the currency), else the base price × the unit's factor. An empty
 * currency accepts any. Null = no price.
 */
export function normalPriceMinor(
  variant: PricingVariant | undefined,
  unitOfMeasureId: string | null | undefined,
  kind: PriceKind,
  currency: string,
): string | null {
  if (!variant) return null;
  const inCurrency = (money: PricingMoney | null) => !!money && (!currency || money.currency === currency);
  const base = kind === 'sale' ? variant.salePrice : variant.purchasePrice;
  const unit = findPricingUnit(variant, unitOfMeasureId);
  if (!unit) return inCurrency(base) ? base!.amountMinorUnits : null;
  const own = kind === 'sale' ? unit.salePrice : unit.purchasePrice;
  if (inCurrency(own)) return own!.amountMinorUnits;
  if (!inCurrency(base)) return null;
  return multiply(base!.amountMinorUnits, factorDecimal(unit.factor));
}

interface ItemBreak {
  minQuantity: Decimal;
  priceMinor: string;
  /** A dated offer: wins over the undated price at the same key. */
  dated: boolean;
}

/** YYYY-MM-DD of today, local time. */
function todayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/** Inclusive YYYY-MM-DD range check; a missing end is open. */
export function inDateRange(date: string, from: string | null | undefined, to: string | null | undefined): boolean {
  return (!from || from.slice(0, 10) <= date) && (!to || date <= to.slice(0, 10));
}

/**
 * Breaks per key — `<v|p>:<id>|<unit id or "">` — dated offers first, then highest break first, so the first one the
 * quantity reaches wins. Items not in force on `date` are left out.
 */
function indexItems(list: PricingList, date: string): Map<string, ItemBreak[]> {
  const index = new Map<string, ItemBreak[]>();
  for (const item of list.items) {
    if (!inDateRange(date, item.validFrom, item.validTo)) continue;
    const key = `${item.productVariantId ? `v:${item.productVariantId}` : `p:${item.productId}`}|${item.unitOfMeasureId ?? ''}`;
    const breaks = index.get(key) ?? [];
    breaks.push({
      minQuantity: parseDecimal(item.minQuantity) ?? { value: 0n, scale: 0 },
      priceMinor: item.priceAmountMinorUnits,
      dated: Boolean(item.validFrom || item.validTo),
    });
    index.set(key, breaks);
  }
  for (const breaks of index.values()) breaks.sort((a, b) => Number(b.dated) - Number(a.dated) || compare(b.minQuantity, a.minQuantity));
  return index;
}

/**
 * Builds the pricer for one document context. A list that is inactive or in
 * another currency than the document is ignored. `kind` picks the normal
 * price lists fall back to: sale (customer lists) or purchase (supplier lists).
 */
export function buildPricer(
  list: PricingList | null | undefined,
  currency: string,
  kind: PriceKind = 'sale',
  options: PricerOptions = {},
): Pricer {
  const date = (options.date || todayIso()).slice(0, 10);
  const active =
    list && list.isActive && (!currency || list.currency === currency) && inDateRange(date, list.validFrom, list.validTo) ? list : null;
  if (!active) return (variant, unitId) => normalPriceMinor(variant, unitId, kind, currency);

  const index = indexItems(active, date);
  const general = adjustFactor(active.adjustPercent);
  const categoryFactors = new Map(Object.entries(active.categoryAdjust ?? {}).map(([id, pct]) => [id, adjustFactor(pct)]));

  return (variant, unitId, quantity) => {
    if (!variant) return null;
    const unit = findPricingUnit(variant, unitId);
    const unitFactor = factorDecimal(unit?.factor);
    const quantityInUnit = lineQuantity(quantity);
    const baseQuantity = times(quantityInUnit, unitFactor);
    // The line's own unit's price first (breaks in that unit), then the base-unit price (breaks in base units).
    if (unit) {
      for (const key of [`v:${variant.id}|${unit.unitOfMeasureId}`, `p:${variant.productId}|${unit.unitOfMeasureId}`]) {
        const hit = index.get(key)?.find((entry) => compare(quantityInUnit, entry.minQuantity) >= 0);
        if (hit) return hit.priceMinor;
      }
    }
    for (const key of [`v:${variant.id}|`, `p:${variant.productId}|`]) {
      const hit = index.get(key)?.find((entry) => compare(baseQuantity, entry.minQuantity) >= 0);
      if (hit) return multiply(hit.priceMinor, unitFactor);
    }
    const normal = normalPriceMinor(variant, unitId, kind, currency);
    const applied =
      variant.categoryId && categoryFactors.has(variant.categoryId) ? categoryFactors.get(variant.categoryId)! : general;
    if (normal === null || applied === null) return normal;
    return multiply(normal, parseDecimal(applied)!);
  };
}
