/**
 * Customer credit limit (migration 0109; W1 of docs/handover/10-simulation-report.md). Pure rule, no I/O:
 *   exposure = the customer's current balance (posted invoices + opening
 *              − credit notes − posted receipts)
 *            + confirmed orders not invoiced yet (what he has already committed to)
 *            + his cheques still in hand (counted as paid by the balance, but not collected yet)
 *            + the new document's total
 *   exceeded = a limit is set and exposure > limit
 * The tenant's mode decides what happens: 'off' never checks, 'warn' only
 * reports (never blocks), 'block' rejects unless the user may override.
 * All amounts are minor units of the customer's currency.
 */
export type CreditLimitMode = 'off' | 'warn' | 'block';

export interface CreditCheckInput {
  mode: CreditLimitMode;
  /** null = unlimited. */
  limitMinor: bigint | null;
  balanceMinor: bigint;
  /** Confirmed orders not invoiced yet + cheques in hand (0 when not computed). */
  committedMinor?: bigint;
  /** The new document's total (0 when only looking). */
  amountMinor: bigint;
  canOverride: boolean;
}

export interface CreditCheckResult {
  exposureMinor: bigint;
  exceeded: boolean;
  /** True only in 'block' mode, when exceeded and the user may not override. */
  blocked: boolean;
}

export function evaluateCreditLimit(input: CreditCheckInput): CreditCheckResult {
  const exposureMinor = input.balanceMinor + (input.committedMinor ?? 0n) + input.amountMinor;
  const exceeded = input.mode !== 'off' && input.limitMinor !== null && exposureMinor > input.limitMinor;
  return { exposureMinor, exceeded, blocked: exceeded && input.mode === 'block' && !input.canOverride };
}

export function parseCreditLimitMode(value: string | null | undefined): CreditLimitMode {
  return value === 'warn' || value === 'block' ? value : 'off';
}

/**
 * Overdue invoices (W1): an open posted invoice whose due date is more than `graceDays` behind. The tenant's mode
 * decides what a new sale on credit does then: 'off' nothing, 'warn' the screen says so (default), 'block' refused
 * unless the user may override (with a reason).
 */
export type OverdueInvoiceMode = 'off' | 'warn' | 'block';

export function parseOverdueInvoiceMode(value: string | null | undefined): OverdueInvoiceMode {
  return value === 'off' || value === 'block' ? value : 'warn';
}

export interface OverdueSummary {
  count: number;
  amountMinor: bigint;
  oldestDays: number;
}

/** The invoices past their due date by more than the grace days. */
export function summarizeOverdue(invoices: readonly { overdueDays: number; outstandingMinor: bigint }[], graceDays: number): OverdueSummary {
  const late = invoices.filter((i) => i.outstandingMinor > 0n && i.overdueDays > graceDays);
  return {
    count: late.length,
    amountMinor: late.reduce((sum, i) => sum + i.outstandingMinor, 0n),
    oldestDays: late.reduce((max, i) => Math.max(max, i.overdueDays), 0),
  };
}
