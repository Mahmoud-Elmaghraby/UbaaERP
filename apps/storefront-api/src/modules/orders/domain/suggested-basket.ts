/**
 * "Your usual order" (tier A5): the lines a customer keeps buying, worked out from their own past orders. The same
 * idea B2B reorder tools use: rebuild the usual basket and its rhythm from history, and flag what is due again.
 * Pure: the service feeds it the orders and prices the result.
 */

export interface PastOrderLine {
  itemId: string;
  variantId: string;
  unitId: string;
  quantity: number;
}

export interface PastOrder {
  at: Date;
  lines: PastOrderLine[];
}

export interface SuggestedLine {
  itemId: string;
  variantId: string;
  unitId: string;
  quantity: number;
  timesOrdered: number;
  lastOrderedAt: Date;
  /** Median whole days between two orders of the line; null = fewer than two distinct order days. */
  everyDays: number | null;
  due: boolean;
}

export const SUGGESTION_RULES = {
  /** How far back to look, and how many orders at most. */
  lookbackDays: 180,
  maxOrders: 20,
  /** With fewer orders than this, everything they ever ordered counts as usual. */
  newCustomerOrders: 3,
  /** At least this many orders must contain a line for it to count as usual. */
  minTimes: 2,
  /** Due once this share of the usual gap has passed (a little early, so the stock does not run out). */
  dueAt: 0.8,
  maxLines: 40,
} as const;

const DAY_MS = 86_400_000;

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

const dayOf = (d: Date): number => Math.floor(d.getTime() / DAY_MS);

/** The orders to look at: the newest first, within the lookback window, capped. */
export function ordersInWindow<T extends { at: Date }>(orders: T[], now: Date): T[] {
  const since = now.getTime() - SUGGESTION_RULES.lookbackDays * DAY_MS;
  return orders
    .filter((o) => o.at.getTime() >= since && o.at.getTime() <= now.getTime())
    .sort((a, b) => b.at.getTime() - a.at.getTime())
    .slice(0, SUGGESTION_RULES.maxOrders);
}

export function suggestBasket(orders: PastOrder[], now: Date): { basedOnOrders: number; lines: SuggestedLine[] } {
  const window = ordersInWindow(orders, now);
  const groups = new Map<string, { line: PastOrderLine; occurrences: { at: Date; quantity: number }[] }>();
  for (const order of window) {
    // A line repeated inside one order counts once, with the quantities added up.
    const perOrder = new Map<string, PastOrderLine>();
    for (const l of order.lines) {
      const key = `${l.variantId}|${l.unitId}`;
      const prev = perOrder.get(key);
      perOrder.set(key, prev ? { ...prev, quantity: prev.quantity + l.quantity } : l);
    }
    for (const [key, l] of perOrder) {
      const g = groups.get(key) ?? { line: l, occurrences: [] };
      g.occurrences.push({ at: order.at, quantity: l.quantity });
      groups.set(key, g);
    }
  }

  const newCustomer = window.length < SUGGESTION_RULES.newCustomerOrders;
  const lines: SuggestedLine[] = [];
  for (const { line, occurrences } of groups.values()) {
    if (!newCustomer && occurrences.length < SUGGESTION_RULES.minTimes) continue;
    const lastOrderedAt = occurrences.reduce((a, o) => (o.at > a ? o.at : a), occurrences[0].at);
    const days = [...new Set(occurrences.map((o) => dayOf(o.at)))].sort((a, b) => a - b);
    const gaps = days.slice(1).map((d, i) => d - days[i]);
    const everyDays = gaps.length ? Math.max(1, Math.round(median(gaps))) : null;
    const sinceLast = dayOf(now) - dayOf(lastOrderedAt);
    lines.push({
      itemId: line.itemId,
      variantId: line.variantId,
      unitId: line.unitId,
      quantity: Math.max(1, Math.round(median(occurrences.map((o) => o.quantity)))),
      timesOrdered: occurrences.length,
      lastOrderedAt,
      everyDays,
      due: everyDays !== null && sinceLast >= everyDays * SUGGESTION_RULES.dueAt,
    });
  }
  lines.sort(
    (a, b) =>
      Number(b.due) - Number(a.due) || b.timesOrdered - a.timesOrdered || b.lastOrderedAt.getTime() - a.lastOrderedAt.getTime(),
  );
  return { basedOnOrders: window.length, lines: lines.slice(0, SUGGESTION_RULES.maxLines) };
}
