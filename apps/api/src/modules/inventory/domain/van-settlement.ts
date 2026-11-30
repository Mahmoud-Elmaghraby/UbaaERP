/**
 * The rep's van settlement (migration 0159) — the arithmetic, kept free of the database so it is unit-tested
 * on its own. Money is bigint minor units; quantities are base-unit numbers rounded to 4 decimals.
 */
export type VanShortageTreatment = 'rep' | 'expense' | 'paid';
export type VanStockBucket = 'loaded' | 'returned' | 'sold' | 'transferredOut' | 'adjusted';

/** Where one stock movement of the van shows on the settlement line. */
export function movementBucket(movementType: string, referenceType: string | null): VanStockBucket {
  switch (movementType) {
    case 'transfer_in':
      return 'loaded';
    case 'transfer_out':
      return 'transferredOut';
    case 'out':
      return 'sold';
    case 'in':
      return referenceType === 'sales_return' ? 'returned' : 'adjusted';
    default:
      return 'adjusted';
  }
}

export interface StockLineFlows {
  loaded: number;
  returned: number;
  sold: number;
  transferredOut: number;
  /** Signed. */
  adjusted: number;
}

export function emptyFlows(): StockLineFlows {
  return { loaded: 0, returned: 0, sold: 0, transferredOut: 0, adjusted: 0 };
}

/** Adds one movement (quantity always positive, its direction from the type) to a line's flows. */
export function addMovement(flows: StockLineFlows, movementType: string, referenceType: string | null, quantity: number): void {
  const bucket = movementBucket(movementType, referenceType);
  const outgoing = movementType === 'out' || movementType === 'transfer_out' || movementType === 'adjustment_decrease';
  if (bucket === 'adjusted') flows.adjusted = round4(flows.adjusted + (outgoing ? -quantity : quantity));
  else flows[bucket] = round4(flows[bucket] + quantity);
}

/** The line's opening: what was on it when the period began, given the on-hand at the count. */
export function openingOf(expected: number, flows: StockLineFlows): number {
  return round4(expected - flows.loaded - flows.returned - flows.adjusted + flows.sold + flows.transferredOut);
}

export interface CashMovement {
  kind: string;
  amountMinor: bigint;
  /** Creation time, ISO — compared with the count's snapshot. */
  sequence: string;
}

export interface CashBreakdown {
  opening: bigint;
  /** Receipts in, less voided receipts and refunds (signed). */
  collections: bigint;
  /** Expenses paid from the box (positive = money out). */
  expenses: bigint;
  /** Transfers out and earlier settlements' hand-overs and differences (positive = money out). */
  handedOver: bigint;
  /** Everything else (signed). */
  other: bigint;
  expected: bigint;
}

const COLLECTION_KINDS = new Set(['payment_received', 'payment_received_void', 'customer_refund']);
const HAND_OVER_KINDS = new Set(['transfer_out', 'van_settlement', 'van_settlement_void']);

/**
 * The rep's box at the count: its opening balance plus every movement created up to `countIso`; the period
 * (after `fromIso`, the previous settlement's count) split into collections, expenses and hand-overs.
 */
export function cashBreakdown(openingBalance: bigint, movements: readonly CashMovement[], fromIso: string | null, countIso: string): CashBreakdown {
  let before = openingBalance;
  const period = { collections: 0n, expenses: 0n, handedOver: 0n, other: 0n };
  for (const m of movements) {
    if (m.sequence > countIso) continue;
    if (fromIso !== null && m.sequence <= fromIso) {
      before += m.amountMinor;
      continue;
    }
    if (COLLECTION_KINDS.has(m.kind)) period.collections += m.amountMinor;
    else if (m.kind === 'expense') period.expenses -= m.amountMinor;
    else if (HAND_OVER_KINDS.has(m.kind)) period.handedOver -= m.amountMinor;
    else period.other += m.amountMinor;
  }
  return {
    opening: before,
    ...period,
    expected: before + period.collections - period.expenses - period.handedOver + period.other,
  };
}

export interface CashPlan {
  /** counted − expected. */
  difference: bigint;
  shortage: bigint;
  surplus: bigint;
  /** Part of the shortage that becomes the rep's loan. */
  toLoan: bigint;
  /** Cash paid in now by the rep for his shortage (goes to the hand-over box). */
  paidIn: bigint;
  /** What leaves the rep's box on the books: the hand-over and the shortage, less a surplus found. */
  outOfRepBox: bigint;
}

export function planCash(input: { expected: bigint; counted: bigint; handOver: bigint; treatment: VanShortageTreatment | null }): CashPlan {
  const difference = input.counted - input.expected;
  const shortage = difference < 0n ? -difference : 0n;
  const surplus = difference > 0n ? difference : 0n;
  return {
    difference,
    shortage,
    surplus,
    toLoan: input.treatment === 'rep' ? shortage : 0n,
    paidIn: input.treatment === 'paid' ? shortage : 0n,
    outOfRepBox: input.handOver - difference,
  };
}

/**
 * What a stock shortage line costs the rep: its cost, or — priced at the selling price — quantity × the
 * item's sale price per base unit (no price = its cost).
 */
export function shortageCharge(quantity: number, costMinor: bigint, salePriceMinor: bigint | null, basis: 'cost' | 'selling'): bigint {
  if (basis === 'cost' || salePriceMinor === null) return costMinor;
  return BigInt(Math.round(quantity * Number(salePriceMinor)));
}

/** The first month of the rep's installments: the month after the settlement's. */
export function nextMonth(isoDate: string): string {
  const [year, month] = isoDate.split('-').map(Number) as [number, number];
  const next = month === 12 ? { y: year + 1, m: 1 } : { y: year, m: month + 1 };
  return `${next.y}-${String(next.m).padStart(2, '0')}-01`;
}

export function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}
