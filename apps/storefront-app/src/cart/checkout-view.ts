import type { SfQuoteDto } from '@erp-platform/contracts';

type MoneyDto = { amountMinorUnits: string; currency: string };
export type RuleTone = 'ok' | 'warn' | 'block';

export interface CheckoutView {
  /** The minimum order and how much is still missing (null once reached). */
  minimum: { amount: MoneyDto; remaining: MoneyDto | null; progress: number } | null;
  /** Shown only when the shop checks credit and the customer has a limit. */
  credit: {
    limit: MoneyDto;
    /** Before this cart; can be negative (already over). */
    available: MoneyDto;
    /** What will be left after this cart; negative = over the limit by that much. */
    afterOrder: MoneyDto;
    /** How much of the limit is used once this cart is added, 0..1 (a bar). */
    used: number;
    tone: RuleTone;
  } | null;
  overdue: { count: number; amount: MoneyDto; tone: RuleTone } | null;
  /** The server will refuse this cart at submit. */
  blocked: boolean;
}

const money = (minor: bigint, currency: string): MoneyDto => ({ amountMinorUnits: minor.toString(), currency });
const ratio = (part: bigint, whole: bigint) => (whole <= 0n ? 1 : Math.min(1, Math.max(0, Number((part * 1000n) / whole) / 1000)));

/**
 * What the cart shows about the shop's rules, from the server's quote: the app never decides a rule itself (the
 * server judges `blocked`, and refuses at submit anyway). Amounts are BigInt minor units, never floats; `progress` and
 * `used` are only bar widths.
 */
export function checkoutView(quote: Pick<SfQuoteDto, 'total' | 'minimumOrder' | 'checks'>): CheckoutView {
  const { total, minimumOrder, checks } = quote;
  const totalMinor = total ? BigInt(total.amountMinorUnits) : 0n;

  let minimum: CheckoutView['minimum'] = null;
  if (minimumOrder) {
    const min = BigInt(minimumOrder.amountMinorUnits);
    const missing = min - totalMinor;
    minimum = { amount: minimumOrder, remaining: missing > 0n ? money(missing, minimumOrder.currency) : null, progress: ratio(totalMinor, min) };
  }

  let credit: CheckoutView['credit'] = null;
  if (checks && checks.creditMode !== 'off' && checks.creditLimit && checks.availableCredit) {
    const limit = BigInt(checks.creditLimit.amountMinorUnits);
    const after = BigInt(checks.availableCredit.amountMinorUnits) - totalMinor;
    credit = {
      limit: checks.creditLimit,
      available: checks.availableCredit,
      afterOrder: money(after, checks.creditLimit.currency),
      used: ratio(limit - after, limit),
      tone: !checks.overLimit ? 'ok' : checks.creditMode === 'block' ? 'block' : 'warn',
    };
  }

  const overdue: CheckoutView['overdue'] =
    checks?.hasOverdue ? { count: checks.overdueCount, amount: checks.overdueAmount, tone: checks.overdueMode === 'block' ? 'block' : 'warn' } : null;

  return { minimum, credit, overdue, blocked: checks?.blocked ?? false };
}

/** −5,000 → 5,000: "over the limit by". */
export function absMoney(m: MoneyDto): MoneyDto {
  const minor = BigInt(m.amountMinorUnits);
  return money(minor < 0n ? -minor : minor, m.currency);
}
