type MoneyDto = { amountMinorUnits: string; currency: string };

export type BalanceState = 'owes' | 'credit' | 'settled';

/** How the customer stands: positive = they owe the shop, negative = the shop owes them (paid ahead). */
export function balanceState(balance: MoneyDto): { state: BalanceState; amount: MoneyDto } {
  const minor = BigInt(balance.amountMinorUnits);
  const abs = minor < 0n ? -minor : minor;
  const state: BalanceState = minor > 0n ? 'owes' : minor < 0n ? 'credit' : 'settled';
  return { state, amount: { amountMinorUnits: abs.toString(), currency: balance.currency } };
}

/** What is left to order on credit: limit − balance (a credit balance adds to it), never below zero. null = no limit. */
export function availableCredit(creditLimit: MoneyDto | null, balance: MoneyDto): MoneyDto | null {
  if (!creditLimit) return null;
  const left = BigInt(creditLimit.amountMinorUnits) - BigInt(balance.amountMinorUnits);
  return { amountMinorUnits: (left > 0n ? left : 0n).toString(), currency: creditLimit.currency };
}

export type StatementPeriod = 'month' | 'quarter' | 'year' | 'all';
export const STATEMENT_PERIODS: StatementPeriod[] = ['month', 'quarter', 'year', 'all'];

/** The YYYY-MM-DD range of a period, ending today (local calendar). 'quarter' = this month and the two before. */
export function periodRange(period: StatementPeriod, today: Date): { from?: string; to?: string } {
  if (period === 'all') return {};
  const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const start =
    period === 'month'
      ? new Date(today.getFullYear(), today.getMonth(), 1)
      : period === 'quarter'
        ? new Date(today.getFullYear(), today.getMonth() - 2, 1)
        : new Date(today.getFullYear(), 0, 1);
  return { from: ymd(start), to: ymd(today) };
}

/** YYYY-MM-DD → dd/mm/yyyy (as the rest of the app shows dates). */
export function formatDay(day: string): string {
  const [y, m, d] = day.split('-');
  return `${d}/${m}/${y}`;
}
