import { Money } from '@erp-platform/shared-kernel';
import { buildAmortisationLines, firstOfMonth, releaseSides } from './amortisation-schedule';

const egp = (minor: number) => Money.fromMinorUnits(minor, 'EGP');

describe('amortisation schedule generation', () => {
  it('splits evenly when the total divides by the months', () => {
    const lines = buildAmortisationLines(egp(1_200_000), '2026-01-01', 12);
    expect(lines).toHaveLength(12);
    expect(lines.every((l) => l.amount.toMinorUnits() === 100_000n)).toBe(true);
    expect(lines[0]).toMatchObject({ lineNo: 1, periodEnd: '2026-01-31' });
    expect(lines[11]).toMatchObject({ lineNo: 12, periodEnd: '2026-12-31' });
  });

  it('gives the rounding rest to the last month so the shares add up exactly', () => {
    const lines = buildAmortisationLines(egp(100_000), '2026-11-01', 3);
    expect(lines.map((l) => l.amount.toMinorUnits())).toEqual([33_333n, 33_333n, 33_334n]);
    expect(lines.reduce((s, l) => s + l.amount.toMinorUnits(), 0n)).toBe(100_000n);
  });

  it('dates every month at its month end across years and February', () => {
    const lines = buildAmortisationLines(egp(400), '2027-12-01', 4);
    expect(lines.map((l) => l.periodEnd)).toEqual(['2027-12-31', '2028-01-31', '2028-02-29', '2028-03-31']);
  });

  it('handles a single month', () => {
    const lines = buildAmortisationLines(egp(999), '2026-05-01', 1);
    expect(lines).toHaveLength(1);
    expect(lines[0]!.amount.toMinorUnits()).toBe(999n);
  });

  it('refuses a total smaller than the month count', () => {
    expect(() => buildAmortisationLines(egp(5), '2026-01-01', 12)).toThrow(RangeError);
  });

  it('normalises a start date to the first of its month', () => {
    expect(firstOfMonth('2026-03-17')).toBe('2026-03-01');
  });

  it('picks the debit/credit sides by kind', () => {
    expect(releaseSides('prepaid_expense', 'bal', 'pnl')).toEqual({ debitAccountId: 'pnl', creditAccountId: 'bal' });
    expect(releaseSides('deferred_revenue', 'bal', 'pnl')).toEqual({ debitAccountId: 'bal', creditAccountId: 'pnl' });
  });
});
