/**
 * A rep's commission for one month (pure; owner's decisions 2026-11-29, migration 0157).
 *
 *  - fixed plan: base × rate. A target, when set, is only tracked (achievement shown).
 *  - tiered plan: achievement = base ÷ target × 100; the rate is the one of the highest tier whose
 *    "from %" the rep reached, and it applies to the WHOLE base (Odoo's levels, Daftra's tiers) —
 *    not progressively. No target for the month → no tier can be judged: rate 0, warning NO_TARGET.
 *  - A base at or below zero (returns above sales in the month) earns nothing: warning NEGATIVE_BASE
 *    when below zero. Amounts are minor units (BigInt); rates are percentages with up to 3 decimals.
 */
export type CommissionPlanKind = 'fixed' | 'tiered';

export interface CommissionTier {
  /** Achievement % from which this tier's rate applies (0 = from the start). */
  fromPercent: number;
  /** Percent of the base. */
  rate: number;
}

export interface CommissionInput {
  kind: CommissionPlanKind;
  /** Fixed plans only. */
  rate: number | null;
  tiers: CommissionTier[];
  baseMinor: bigint;
  /** The month's target (company currency), or null. */
  targetMinor: bigint | null;
}

export interface CommissionResult {
  /** base ÷ target × 100, rounded down to 2 decimals; null with no target. */
  achievementPercent: number | null;
  rate: number;
  commissionMinor: bigint;
  warnings: ('NO_TARGET' | 'NEGATIVE_BASE' | 'BELOW_FIRST_TIER')[];
}

/** Rates carry up to 3 decimals: kept as integer thousandths so the money math stays exact. */
const RATE_SCALE = 1000n;

export function computeCommission(input: CommissionInput): CommissionResult {
  const warnings: CommissionResult['warnings'] = [];
  const achievementPercent =
    input.targetMinor !== null && input.targetMinor > 0n ? floorPercent(input.baseMinor, input.targetMinor) : null;

  let rate = 0;
  if (input.kind === 'fixed') {
    rate = input.rate ?? 0;
  } else if (achievementPercent === null) {
    warnings.push('NO_TARGET');
  } else {
    const tier = tierFor(input.tiers, achievementPercent);
    if (tier) rate = tier.rate;
    else warnings.push('BELOW_FIRST_TIER');
  }

  if (input.baseMinor < 0n) warnings.push('NEGATIVE_BASE');
  const commissionMinor = input.baseMinor > 0n ? percentOf(input.baseMinor, rate) : 0n;
  return { achievementPercent, rate, commissionMinor, warnings };
}

/** The highest tier whose threshold the achievement reached, or null below every tier. */
export function tierFor(tiers: CommissionTier[], achievementPercent: number): CommissionTier | null {
  let best: CommissionTier | null = null;
  for (const tier of tiers) {
    if (achievementPercent + 1e-9 >= tier.fromPercent && (!best || tier.fromPercent > best.fromPercent)) best = tier;
  }
  return best;
}

/** amount × rate% rounded half up (rate with up to 3 decimals). */
export function percentOf(amountMinor: bigint, rate: number): bigint {
  const scaledRate = BigInt(Math.round(rate * Number(RATE_SCALE)));
  const denominator = 100n * RATE_SCALE;
  const product = amountMinor * scaledRate;
  const sign = product < 0n ? -1n : 1n;
  const abs = product < 0n ? -product : product;
  return sign * ((abs + denominator / 2n) / denominator);
}

/** part ÷ whole × 100, rounded down to two decimals. */
function floorPercent(part: bigint, whole: bigint): number {
  const hundredths = (part * 10000n) / whole;
  return Number(hundredths) / 100;
}

/**
 * Validates a plan's tiers: at least one, thresholds unique, the rate rising (or equal) with the
 * threshold — a higher achievement never pays a lower rate. Returns the tiers sorted.
 */
export function normalizeTiers(tiers: CommissionTier[]): { tiers: CommissionTier[]; error: 'NO_TIERS' | 'DUPLICATE_TIER' | 'TIERS_NOT_RISING' | null } {
  if (tiers.length === 0) return { tiers, error: 'NO_TIERS' };
  const sorted = [...tiers].sort((a, b) => a.fromPercent - b.fromPercent);
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i]!.fromPercent === sorted[i - 1]!.fromPercent) return { tiers: sorted, error: 'DUPLICATE_TIER' };
    if (sorted[i]!.rate < sorted[i - 1]!.rate) return { tiers: sorted, error: 'TIERS_NOT_RISING' };
  }
  return { tiers: sorted, error: null };
}

/**
 * Splits an amount over parts in proportion to their weights; the last part takes the rounding.
 * Parts with zero or negative weight get nothing; no positive weight → everything on the first part.
 */
export function splitByWeight<T extends { weight: bigint }>(total: bigint, parts: T[]): (T & { amount: bigint })[] {
  const positive = parts.filter((p) => p.weight > 0n);
  const weightTotal = positive.reduce((sum, p) => sum + p.weight, 0n);
  if (positive.length === 0 || weightTotal === 0n) return parts.length ? [{ ...parts[0]!, amount: total }] : [];
  let given = 0n;
  return positive.map((part, index) => {
    const amount = index === positive.length - 1 ? total - given : (total * part.weight) / weightTotal;
    given += amount;
    return { ...part, amount };
  });
}
