import { lineKey, MAX_QUANTITY, type CartLine } from '../cart/cart-logic';

/**
 * Adds the picked lines of "your usual order" to the cart. A line already in the cart keeps the customer's own
 * quantity (adding again would double it by mistake); only new lines are added. Pure.
 */
export function addUsualToCart(cart: readonly CartLine[], picks: readonly CartLine[]): { lines: CartLine[]; added: number; alreadyIn: number } {
  const inCart = new Set(cart.map(lineKey));
  const fresh = picks
    .filter((p) => p.quantity > 0 && !inCart.has(lineKey(p)))
    .map((p) => ({ ...p, quantity: Math.min(MAX_QUANTITY, Math.floor(p.quantity)) }));
  return { lines: [...cart, ...fresh], added: fresh.length, alreadyIn: picks.filter((p) => p.quantity > 0).length - fresh.length };
}

/** Whole days since a date, by calendar day (local time). */
export function daysSince(date: Date, now: Date): number {
  const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000;
  return Math.max(0, Math.round(day(now) - day(date)));
}
