import { Money } from '@erp-platform/shared-kernel';

/**
 * Prepaid expense / deferred revenue (مصروف مقدم / إيراد مؤجل) — pure
 * rules, no database. A schedule releases `total` over `months` equal
 * monthly shares, the last month taking the rounding rest so the shares
 * always add up to the total exactly.
 */
export type AmortisationKind = 'prepaid_expense' | 'deferred_revenue';

export const AMORTISATION_SOURCE = 'amortisation_schedule';

export interface AmortisationLinePlan {
  lineNo: number;
  /** Last day of the month (the release entry's date). */
  periodEnd: string;
  amount: Money;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** First day of the given date's month. */
export function firstOfMonth(date: string): string {
  return `${date.slice(0, 7)}-01`;
}

function monthEndOf(year: number, month: number): string {
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${pad(month)}-${pad(last)}`;
}

export function buildAmortisationLines(total: Money, startMonth: string, months: number): AmortisationLinePlan[] {
  if (!Number.isInteger(months) || months < 1) throw new RangeError('months must be a positive integer');
  if (!total.isPositive()) throw new RangeError('total must be positive');
  const minor = total.toMinorUnits();
  const count = BigInt(months);
  const share = minor / count; // bigint division floors
  const lastShare = minor - share * (count - 1n);
  const [y, m] = startMonth.split('-').map(Number) as [number, number];
  const lines: AmortisationLinePlan[] = [];
  for (let i = 0; i < months; i += 1) {
    const index = y * 12 + (m - 1) + i;
    const year = Math.floor(index / 12);
    const month = (index % 12) + 1;
    const amount = i === months - 1 ? lastShare : share;
    lines.push({ lineNo: i + 1, periodEnd: monthEndOf(year, month), amount: Money.fromMinorUnits(amount, total.currency) });
  }
  // A total smaller than the month count would give zero-amount months — not allowed.
  if (share === 0n) throw new RangeError('total is smaller than the number of months');
  return lines;
}

/**
 * The release entry's two lines: prepaid → Dr expense / Cr prepaid asset;
 * deferred → Dr deferred revenue / Cr revenue.
 */
export function releaseSides(kind: AmortisationKind, balanceAccountId: string, pnlAccountId: string): { debitAccountId: string; creditAccountId: string } {
  return kind === 'prepaid_expense'
    ? { debitAccountId: pnlAccountId, creditAccountId: balanceAccountId }
    : { debitAccountId: balanceAccountId, creditAccountId: pnlAccountId };
}

/** Account types each side must have, by kind. */
export function expectedAccountTypes(kind: AmortisationKind): { balance: string; pnl: string } {
  return kind === 'prepaid_expense' ? { balance: 'asset', pnl: 'expense' } : { balance: 'liability', pnl: 'revenue' };
}
