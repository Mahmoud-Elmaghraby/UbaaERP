import { addMovement, cashBreakdown, emptyFlows, movementBucket, nextMonth, openingOf, planCash, shortageCharge } from './van-settlement';

describe('van settlement arithmetic', () => {
  it('puts each movement of the van in its column', () => {
    expect(movementBucket('transfer_in', 'stock_transfer')).toBe('loaded');
    expect(movementBucket('transfer_out', 'stock_transfer')).toBe('transferredOut');
    expect(movementBucket('out', 'delivery')).toBe('sold');
    expect(movementBucket('in', 'sales_return')).toBe('returned');
    expect(movementBucket('adjustment_decrease', 'van_settlement')).toBe('adjusted');
  });

  it('derives the opening from the on-hand at the count and the period flows', () => {
    const flows = emptyFlows();
    addMovement(flows, 'transfer_in', 'stock_transfer', 50);
    addMovement(flows, 'out', 'delivery', 30);
    addMovement(flows, 'in', 'sales_return', 2);
    addMovement(flows, 'adjustment_decrease', 'stock_count', 1);
    // 10 opening + 50 loaded + 2 returned − 30 sold − 1 adjusted = 31 on hand
    expect(flows).toEqual({ loaded: 50, returned: 2, sold: 30, transferredOut: 0, adjusted: -1 });
    expect(openingOf(31, flows)).toBe(10);
  });

  it('splits the rep box into opening and the period, up to the count only', () => {
    const b = cashBreakdown(
      100n,
      [
        { kind: 'payment_received', amountMinor: 500n, sequence: '2026-11-29T10:00:00.000Z' },
        { kind: 'transfer_out', amountMinor: -200n, sequence: '2026-11-29T18:00:00.000Z' },
        { kind: 'payment_received', amountMinor: 1000n, sequence: '2026-11-30T09:00:00.000Z' },
        { kind: 'expense', amountMinor: -50n, sequence: '2026-11-30T11:00:00.000Z' },
        { kind: 'van_settlement', amountMinor: -300n, sequence: '2026-11-30T08:00:00.000Z' },
        { kind: 'payment_received', amountMinor: 999n, sequence: '2026-11-30T20:00:00.000Z' },
      ],
      '2026-11-29T20:00:00.000Z',
      '2026-11-30T19:00:00.000Z',
    );
    expect(b).toEqual({ opening: 400n, collections: 1000n, expenses: 50n, handedOver: 300n, other: 0n, expected: 1050n });
  });

  it('plans a cash shortage on the rep, paid in, or an expense', () => {
    expect(planCash({ expected: 1000n, counted: 900n, handOver: 900n, treatment: 'rep' })).toEqual({
      difference: -100n,
      shortage: 100n,
      surplus: 0n,
      toLoan: 100n,
      paidIn: 0n,
      outOfRepBox: 1000n,
    });
    expect(planCash({ expected: 1000n, counted: 900n, handOver: 900n, treatment: 'paid' }).paidIn).toBe(100n);
    expect(planCash({ expected: 1000n, counted: 1050n, handOver: 1000n, treatment: null })).toMatchObject({ surplus: 50n, toLoan: 0n, outOfRepBox: 950n });
  });

  it('charges a stock shortage at cost or at the selling price', () => {
    expect(shortageCharge(3, 450n, 200n, 'cost')).toBe(450n);
    expect(shortageCharge(3, 450n, 200n, 'selling')).toBe(600n);
    expect(shortageCharge(3, 450n, null, 'selling')).toBe(450n);
  });

  it('starts installments the month after the settlement', () => {
    expect(nextMonth('2026-11-30')).toBe('2026-12-01');
    expect(nextMonth('2026-12-15')).toBe('2027-01-01');
  });
});
