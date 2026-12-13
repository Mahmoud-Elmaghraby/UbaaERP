import type { SfQuoteRequest } from '@erp-platform/contracts';

/** A line in the cart, as kept on the device. Prices are never stored here: the server quotes them. */
export interface CartLine {
  itemId: string;
  variantId: string;
  unitId: string;
  quantity: number;
  /** For showing the cart offline or before the quote returns. */
  name: string;
  unitName: string;
}

export const MAX_QUANTITY = 100_000;

export const lineKey = (l: Pick<CartLine, 'variantId' | 'unitId'>) => `${l.variantId}:${l.unitId}`;

/** Adds `delta` (may be negative) to a line; a line that reaches 0 is removed. */
export function changeQuantity(lines: CartLine[], line: Omit<CartLine, 'quantity'>, delta: number): CartLine[] {
  const key = lineKey(line);
  const existing = lines.find((l) => lineKey(l) === key);
  const next = Math.min(MAX_QUANTITY, Math.max(0, (existing?.quantity ?? 0) + delta));
  if (next === 0) return lines.filter((l) => lineKey(l) !== key);
  if (existing) return lines.map((l) => (lineKey(l) === key ? { ...l, quantity: next } : l));
  return [...lines, { ...line, quantity: next }];
}

export function setQuantity(lines: CartLine[], key: string, quantity: number): CartLine[] {
  const q = Math.min(MAX_QUANTITY, Math.max(0, Math.floor(quantity)));
  return q === 0 ? lines.filter((l) => lineKey(l) !== key) : lines.map((l) => (lineKey(l) === key ? { ...l, quantity: q } : l));
}

/** The request body for quote / place order. */
export function toRequestLines(lines: CartLine[]): SfQuoteRequest['lines'] {
  return lines.map(({ itemId, variantId, unitId, quantity }) => ({ itemId, variantId, unitId, quantity, note: null }));
}

/**
 * A quantity the customer typed: Western or Arabic-Indic digits (٠-٩, ۰-۹), spaces ignored. Null when it is not a
 * whole number (the field then keeps the old quantity); 0 = remove the line; capped at MAX_QUANTITY.
 */
export function parseQuantity(text: string): number | null {
  const digits = text
    .replace(/\s/g, '')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
  if (!/^\d{1,9}$/.test(digits)) return null;
  return Math.min(MAX_QUANTITY, Number(digits));
}
