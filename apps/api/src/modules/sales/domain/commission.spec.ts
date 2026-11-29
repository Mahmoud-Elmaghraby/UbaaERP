import { computeCommission, normalizeTiers, percentOf, splitByWeight, tierFor } from './commission';

const tiers = [
  { fromPercent: 0, rate: 0 },
  { fromPercent: 80, rate: 1.5 },
  { fromPercent: 100, rate: 2.5 },
];

describe('computeCommission', () => {
  it('fixed plan: base × rate, the target only tracked', () => {
    const r = computeCommission({ kind: 'fixed', rate: 2, tiers: [], baseMinor: 1_000_000n, targetMinor: 2_000_000n });
    expect(r.commissionMinor).toBe(20_000n);
    expect(r.rate).toBe(2);
    expect(r.achievementPercent).toBe(50);
    expect(r.warnings).toEqual([]);
  });

  it('fixed plan without a target has no achievement', () => {
    const r = computeCommission({ kind: 'fixed', rate: 1.5, tiers: [], baseMinor: 333_333n, targetMinor: null });
    expect(r.achievementPercent).toBeNull();
    expect(r.commissionMinor).toBe(5_000n); // 4999.995 → 5000 (half up)
  });

  it('tiered plan: the reached tier applies to the whole amount', () => {
    const below = computeCommission({ kind: 'tiered', rate: null, tiers, baseMinor: 790_000n, targetMinor: 1_000_000n });
    expect(below.achievementPercent).toBe(79);
    expect(below.rate).toBe(0);
    expect(below.commissionMinor).toBe(0n);

    const mid = computeCommission({ kind: 'tiered', rate: null, tiers, baseMinor: 800_000n, targetMinor: 1_000_000n });
    expect(mid.rate).toBe(1.5);
    expect(mid.commissionMinor).toBe(12_000n);

    const over = computeCommission({ kind: 'tiered', rate: null, tiers, baseMinor: 1_250_000n, targetMinor: 1_000_000n });
    expect(over.achievementPercent).toBe(125);
    expect(over.rate).toBe(2.5);
    expect(over.commissionMinor).toBe(31_250n);
  });

  it('achievement is rounded down, so 99.999% does not reach the 100% tier', () => {
    const r = computeCommission({ kind: 'tiered', rate: null, tiers, baseMinor: 999_999n, targetMinor: 1_000_000n });
    expect(r.achievementPercent).toBe(99.99);
    expect(r.rate).toBe(1.5);
  });

  it('tiered plan without a target pays nothing and says why', () => {
    const r = computeCommission({ kind: 'tiered', rate: null, tiers, baseMinor: 500_000n, targetMinor: null });
    expect(r.commissionMinor).toBe(0n);
    expect(r.warnings).toEqual(['NO_TARGET']);
  });

  it('below the first tier', () => {
    const r = computeCommission({ kind: 'tiered', rate: null, tiers: [{ fromPercent: 50, rate: 1 }], baseMinor: 100n, targetMinor: 1_000n });
    expect(r.warnings).toEqual(['BELOW_FIRST_TIER']);
    expect(r.commissionMinor).toBe(0n);
  });

  it('a negative base (returns above sales) earns nothing', () => {
    const r = computeCommission({ kind: 'fixed', rate: 2, tiers: [], baseMinor: -50_000n, targetMinor: null });
    expect(r.commissionMinor).toBe(0n);
    expect(r.warnings).toEqual(['NEGATIVE_BASE']);
  });
});

describe('helpers', () => {
  it('percentOf keeps three-decimal rates exact', () => {
    expect(percentOf(1_000_000n, 1.125)).toBe(11_250n);
    expect(percentOf(1n, 50)).toBe(1n); // 0.5 → 1 (half up)
  });

  it('tierFor picks the highest reached threshold regardless of order', () => {
    expect(tierFor([tiers[2]!, tiers[0]!, tiers[1]!], 85)?.rate).toBe(1.5);
  });

  it('normalizeTiers sorts and refuses duplicates or a falling rate', () => {
    expect(normalizeTiers([tiers[2]!, tiers[0]!]).tiers.map((t) => t.fromPercent)).toEqual([0, 100]);
    expect(normalizeTiers([]).error).toBe('NO_TIERS');
    expect(normalizeTiers([{ fromPercent: 10, rate: 1 }, { fromPercent: 10, rate: 2 }]).error).toBe('DUPLICATE_TIER');
    expect(normalizeTiers([{ fromPercent: 10, rate: 2 }, { fromPercent: 20, rate: 1 }]).error).toBe('TIERS_NOT_RISING');
  });

  it('splitByWeight gives the rounding to the last part', () => {
    const parts = splitByWeight(100n, [
      { key: 'a', weight: 1n },
      { key: 'b', weight: 1n },
      { key: 'c', weight: 1n },
    ]);
    expect(parts.map((p) => p.amount)).toEqual([33n, 33n, 34n]);
    expect(splitByWeight(10n, [{ key: 'x', weight: 0n }]).map((p) => p.amount)).toEqual([10n]);
  });
});
