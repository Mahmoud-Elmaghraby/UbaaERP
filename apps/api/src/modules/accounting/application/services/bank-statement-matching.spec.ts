import { assertMatchingAmount, dropAlreadyImported } from './bank-statements.service';

describe('dropAlreadyImported', () => {
  const line = (date: string, amount: string, reference: string | null, description: string | null = null) => ({
    date,
    amountMinorUnits: amount,
    reference,
    description,
  });

  it('skips a line already imported (same date, amount and reference)', () => {
    const result = dropAlreadyImported([line('2026-11-01', '5000', 'TRX-1'), line('2026-11-02', '700', 'TRX-2')], [line('2026-11-01', '5000', 'TRX-1')]);
    expect(result.skipped).toBe(1);
    expect(result.fresh.map((l) => l.reference)).toEqual(['TRX-2']);
  });

  it('falls back to the description when there is no reference, ignoring case and spacing', () => {
    const result = dropAlreadyImported([line('2026-11-01', '-150', null, 'Bank  Fees')], [line('2026-11-01', '-150', null, 'bank fees')]);
    expect(result).toEqual({ fresh: [], skipped: 1 });
  });

  it('keeps a second identical line when only one was imported before', () => {
    const fee = line('2026-11-01', '-150', null, 'رسوم');
    const result = dropAlreadyImported([fee, { ...fee }], [fee]);
    expect(result.skipped).toBe(1);
    expect(result.fresh).toHaveLength(1);
  });

  it('does not treat a different amount, sign or date as a duplicate', () => {
    const result = dropAlreadyImported(
      [line('2026-11-01', '-5000', 'TRX-1'), line('2026-11-01', '5001', 'TRX-1'), line('2026-11-03', '5000', 'TRX-1')],
      [line('2026-11-01', '5000', 'TRX-1')],
    );
    expect(result.skipped).toBe(0);
  });
});

describe('assertMatchingAmount', () => {
  it('accepts the same amount and direction', () => {
    expect(() => assertMatchingAmount(5000n, 5000n, false)).not.toThrow();
    expect(() => assertMatchingAmount(-700n, -700n, false)).not.toThrow();
  });

  it('refuses a different amount unless explicitly allowed', () => {
    expect(() => assertMatchingAmount(5000n, 4990n, false)).toThrow(expect.objectContaining({ code: 'BANK_STATEMENT.AMOUNT_MISMATCH' }));
    expect(() => assertMatchingAmount(5000n, 4990n, true)).not.toThrow();
  });

  it('always refuses the opposite direction (a deposit is not a payment)', () => {
    expect(() => assertMatchingAmount(5000n, -5000n, true)).toThrow(expect.objectContaining({ code: 'BANK_STATEMENT.DIRECTION_MISMATCH' }));
  });
});
