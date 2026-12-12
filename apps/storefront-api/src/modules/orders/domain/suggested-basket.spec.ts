import { suggestBasket, type PastOrder } from './suggested-basket';

const NOW = new Date('2026-12-12T10:00:00Z');
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);
const line = (v: string, quantity: number, unit = 'u1') => ({ itemId: `i-${v}`, variantId: v, unitId: unit, quantity });
const order = (ago: number, ...lines: ReturnType<typeof line>[]): PastOrder => ({ at: daysAgo(ago), lines });

describe('suggestBasket', () => {
  it('returns nothing without history', () => {
    expect(suggestBasket([], NOW)).toEqual({ basedOnOrders: 0, lines: [] });
  });

  it('a new customer (under 3 orders) gets everything they ordered, without a rhythm from one order', () => {
    const r = suggestBasket([order(5, line('a', 4), line('b', 1))], NOW);
    expect(r.basedOnOrders).toBe(1);
    expect(r.lines.map((l) => [l.variantId, l.quantity, l.everyDays, l.due])).toEqual([
      ['a', 4, null, false],
      ['b', 1, null, false],
    ]);
  });

  it('with enough orders, keeps only lines bought at least twice, with the median quantity', () => {
    const r = suggestBasket([order(30, line('a', 10), line('once', 1)), order(20, line('a', 6)), order(10, line('a', 20))], NOW);
    expect(r.lines.map((l) => l.variantId)).toEqual(['a']);
    expect(r.lines[0]).toMatchObject({ quantity: 10, timesOrdered: 3, everyDays: 10 });
  });

  it('flags a line due once 80% of its usual gap has passed, and lists due lines first', () => {
    const r = suggestBasket(
      [
        order(40, line('weekly', 2), line('monthly', 1)),
        order(33, line('weekly', 2)),
        order(26, line('weekly', 2)),
        order(10, line('monthly', 1), line('weekly', 2)),
        order(3, line('weekly', 2)),
      ],
      NOW,
    );
    const byId = Object.fromEntries(r.lines.map((l) => [l.variantId, l]));
    expect(byId.weekly).toMatchObject({ everyDays: 7, due: false }); // 3 days since, 7-day rhythm
    expect(byId.monthly).toMatchObject({ everyDays: 30, due: false }); // 10 of 30
    const at = (now: Date) => suggestBasket([order(40, line('m', 1)), order(10, line('m', 1)), order(9, line('x', 1))], now).lines;
    expect(at(daysAgo(-13))[0]).toMatchObject({ variantId: 'm', due: false }); // 23 days of 30
    expect(at(daysAgo(-14))[0]).toMatchObject({ variantId: 'm', due: true }); // 24 days of 30 = 80%
    expect(r.lines[0].variantId).toBe('weekly'); // not due either: ordered more often
  });

  it('treats the same variant in another unit as another line, and adds up a line repeated in one order', () => {
    const r = suggestBasket([order(2, line('a', 1, 'box'), line('a', 3, 'box'), line('a', 5, 'piece'))], NOW);
    expect(r.lines.map((l) => [l.unitId, l.quantity, l.timesOrdered])).toEqual([
      ['box', 4, 1],
      ['piece', 5, 1],
    ]);
  });

  it('ignores orders older than 180 days and keeps the newest 20', () => {
    expect(suggestBasket([order(200, line('old', 1))], NOW).basedOnOrders).toBe(0);
    const many = Array.from({ length: 25 }, (_, i) => order(i, line('a', 1)));
    expect(suggestBasket(many, NOW).basedOnOrders).toBe(20);
  });

  it('two orders on the same day give no rhythm', () => {
    const r = suggestBasket([order(1, line('a', 1)), order(1, line('a', 1)), order(1, line('b', 1))], NOW);
    expect(r.lines.find((l) => l.variantId === 'a')).toMatchObject({ everyDays: null, due: false, timesOrdered: 2 });
  });
});
