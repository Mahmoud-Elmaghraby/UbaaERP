import { liabilityShares } from './payroll-liabilities';

describe('liabilityShares (migration 0139)', () => {
  const ins = '11111111-1111-1111-1111-111111111111';
  const tax = '22222222-2222-2222-2222-222222222222';

  it('splits the deductions actually taken by each liability component\'s share', () => {
    const lines = [
      { kind: 'deduction', accountId: ins, value: 1100n },
      { kind: 'deduction', accountId: null, value: 900n },
      { kind: 'earning', accountId: null, value: 5000n },
    ];
    // Full month, nothing capped: taken = raw.
    expect(liabilityShares(lines, 2000n, 2000n)).toEqual([{ accountId: ins, amountMinorUnits: '1100' }]);
    // Half month: half of it.
    expect(liabilityShares(lines, 2000n, 1000n)).toEqual([{ accountId: ins, amountMinorUnits: '550' }]);
  });

  it('gives the rounding remainder to the last account when every deduction is a liability', () => {
    const lines = [
      { kind: 'deduction', accountId: ins, value: 1n },
      { kind: 'deduction', accountId: tax, value: 2n },
    ];
    const shares = liabilityShares(lines, 3n, 100n);
    expect(shares.reduce((s, x) => s + BigInt(x.amountMinorUnits), 0n)).toBe(100n);
  });

  it('is empty without liability components or deductions', () => {
    expect(liabilityShares([{ kind: 'deduction', accountId: null, value: 10n }], 10n, 10n)).toEqual([]);
    expect(liabilityShares([{ kind: 'deduction', accountId: ins, value: 10n }], 10n, 0n)).toEqual([]);
  });
});
