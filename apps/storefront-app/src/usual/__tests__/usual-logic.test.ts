import type { CartLine } from '../../cart/cart-logic';
import { addUsualToCart, daysSince } from '../usual-logic';

const line = (variantId: string, quantity: number, unitId = 'u'): CartLine => ({ itemId: `i-${variantId}`, variantId, unitId, quantity, name: variantId, unitName: unitId });

describe('addUsualToCart', () => {
  it('adds new lines after the cart, and leaves a line already there as the customer set it', () => {
    const r = addUsualToCart([line('a', 7)], [line('a', 2), line('b', 3), line('a', 1, 'box')]);
    expect(r.lines).toEqual([line('a', 7), line('b', 3), line('a', 1, 'box')]);
    expect(r).toMatchObject({ added: 2, alreadyIn: 1 });
  });

  it('skips zero quantities', () => {
    expect(addUsualToCart([], [line('a', 0)])).toEqual({ lines: [], added: 0, alreadyIn: 0 });
  });
});

describe('daysSince', () => {
  it('counts calendar days, never negative', () => {
    expect(daysSince(new Date(2026, 11, 1, 23, 0), new Date(2026, 11, 2, 1, 0))).toBe(1);
    expect(daysSince(new Date(2026, 11, 12), new Date(2026, 11, 12, 20))).toBe(0);
    expect(daysSince(new Date(2026, 11, 13), new Date(2026, 11, 12))).toBe(0);
  });
});
