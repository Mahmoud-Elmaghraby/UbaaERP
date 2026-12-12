import { Money } from '@erp-platform/shared-kernel';

/**
 * Prices a cart from cached source prices (plan §2.2 "Cart"): the customer's own price list first, then the source's
 * default prices. Prices come from the source already resolved per variant and unit; no rule is applied here. Pure.
 */
export interface PricedUnitCandidate {
  itemId: string;
  variantId: string;
  unitId: string;
  itemName: string;
  unitName: string;
  /** The customer's list price, then the default price; null when neither exists. */
  listPrice: Money | null;
  defaultPrice: Money | null;
}

export interface CartLineInput {
  itemId: string;
  variantId: string;
  unitId: string;
  quantity: number;
  note: string | null;
}

export interface PricedLine extends CartLineInput {
  itemName: string;
  unitName: string;
  unitPrice: Money;
  lineTotal: Money;
}

export interface UnavailableLine {
  itemId: string;
  variantId: string;
  unitId: string;
  reason: 'not_found' | 'no_price';
}

export interface CartPricing {
  lines: PricedLine[];
  unavailable: UnavailableLine[];
  total: Money | null;
}

export const candidateKey = (variantId: string, unitId: string): string => `${variantId}:${unitId}`;

export function priceCart(lines: CartLineInput[], candidates: Map<string, PricedUnitCandidate>): CartPricing {
  const priced: PricedLine[] = [];
  const unavailable: UnavailableLine[] = [];
  for (const line of lines) {
    const c = candidates.get(candidateKey(line.variantId, line.unitId));
    if (!c || c.itemId !== line.itemId) {
      unavailable.push({ itemId: line.itemId, variantId: line.variantId, unitId: line.unitId, reason: 'not_found' });
      continue;
    }
    const unitPrice = c.listPrice ?? c.defaultPrice;
    if (!unitPrice) {
      unavailable.push({ itemId: line.itemId, variantId: line.variantId, unitId: line.unitId, reason: 'no_price' });
      continue;
    }
    priced.push({ ...line, itemName: c.itemName, unitName: c.unitName, unitPrice, lineTotal: unitPrice.multiplyByQuantity(line.quantity) });
  }
  // One currency per client's catalogue; Money.add refuses a mix rather than summing it silently.
  const total = priced.reduce<Money | null>((sum, l) => (sum ? sum.add(l.lineTotal) : l.lineTotal), null);
  return { lines: priced, unavailable, total };
}
