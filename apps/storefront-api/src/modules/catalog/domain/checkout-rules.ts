import type { Money } from '@erp-platform/shared-kernel';

export type CreditRuleMode = 'off' | 'warn' | 'block';

/**
 * What the source says about the customer (read live) plus the storefront's own orders the source has not confirmed
 * yet. The source counts confirmed orders not invoiced (`committed`) and the balance; orders still 'submitted' or
 * 'received' (a draft there) are counted only here, so no order is counted twice.
 */
export interface CheckoutRuleInputs {
  /** The cart's total; null = empty cart. */
  total: Money | null;
  minimumOrder: Money | null;
  creditLimit: Money | null;
  balance: Money;
  committed: Money;
  /** Storefront orders not confirmed in the source yet, in the customer's currency. */
  openOrders: Money;
  mode: CreditRuleMode;
  overdueMode: CreditRuleMode;
  overdueCount: number;
}

export interface CheckoutRuleResult {
  belowMinimum: boolean;
  /** The limit minus what is already owed or committed, before this cart; null = no limit. Can be negative. */
  availableMinor: bigint | null;
  /** The check is on, a limit is set and this cart would take the customer above it. */
  overLimit: boolean;
  /** Overdue invoices and the shop's rule says to say so (warn) or refuse (block). */
  hasOverdue: boolean;
  /** Submit is refused: below the minimum, or the shop blocks over-limit / overdue sales. */
  blocked: boolean;
}

/**
 * The same rule the ERP applies when staff confirm an order (Ubaa's CustomerCreditService), run before the customer
 * submits so he is told now and not after review. Amounts in another currency than the customer's cannot be compared
 * without a rate: they count as 0, like the ERP. Pure.
 */
export function evaluateCheckout(i: CheckoutRuleInputs): CheckoutRuleResult {
  const currency = i.balance.currency;
  const minor = (m: Money | null) => (m && m.currency === currency ? m.toMinorUnits() : 0n);
  const totalMinor = minor(i.total);

  const belowMinimum =
    i.total !== null && i.minimumOrder !== null && i.minimumOrder.currency === i.total.currency && i.total.toMinorUnits() < i.minimumOrder.toMinorUnits();

  const limitMinor = i.creditLimit && i.creditLimit.currency === currency ? i.creditLimit.toMinorUnits() : null;
  const exposureMinor = minor(i.balance) + minor(i.committed) + minor(i.openOrders);
  const availableMinor = limitMinor === null ? null : limitMinor - exposureMinor;
  // An empty cart adds nothing, even for a customer already over his limit.
  const overLimit = i.mode !== 'off' && availableMinor !== null && totalMinor > 0n && totalMinor > availableMinor;
  const hasOverdue = i.overdueMode !== 'off' && i.overdueCount > 0;

  return {
    belowMinimum,
    availableMinor,
    overLimit,
    hasOverdue,
    blocked: belowMinimum || (overLimit && i.mode === 'block') || (hasOverdue && i.overdueMode === 'block'),
  };
}
