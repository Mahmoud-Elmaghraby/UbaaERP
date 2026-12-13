import { changeQuantity, lineKey, MAX_QUANTITY, parseQuantity, setQuantity, toRequestLines, type CartLine } from '../cart-logic';

const base = { itemId: 'i1', variantId: 'v1', unitId: 'u1', name: 'شاي', unitName: 'علبة' };
const other = { ...base, unitId: 'u2', unitName: 'كرتونة' };

describe('cart logic', () => {
  it('adds a line, then increments it', () => {
    let lines: CartLine[] = changeQuantity([], base, 1);
    lines = changeQuantity(lines, base, 2);
    expect(lines).toEqual([{ ...base, quantity: 3 }]);
  });

  it('keeps the same variant in another unit as a separate line', () => {
    const lines = changeQuantity(changeQuantity([], base, 1), other, 1);
    expect(lines.map(lineKey)).toEqual(['v1:u1', 'v1:u2']);
  });

  it('removes a line that reaches zero and never goes negative', () => {
    expect(changeQuantity(changeQuantity([], base, 1), base, -5)).toEqual([]);
    expect(changeQuantity([], base, -1)).toEqual([]);
  });

  it('caps the quantity at the contract maximum', () => {
    expect(changeQuantity([], base, MAX_QUANTITY + 10)[0].quantity).toBe(MAX_QUANTITY);
    expect(setQuantity([{ ...base, quantity: 1 }], 'v1:u1', 2.7)[0].quantity).toBe(2);
    expect(setQuantity([{ ...base, quantity: 1 }], 'v1:u1', 0)).toEqual([]);
  });

  it('sends only ids and quantities to the server (never a price)', () => {
    expect(toRequestLines([{ ...base, quantity: 2 }])).toEqual([{ itemId: 'i1', variantId: 'v1', unitId: 'u1', quantity: 2, note: null }]);
  });

  it('reads a typed quantity in Western or Arabic digits', () => {
    expect(parseQuantity('25')).toBe(25);
    expect(parseQuantity('٢٥')).toBe(25);
    expect(parseQuantity('۱۲')).toBe(12);
    expect(parseQuantity(' 1 0 ')).toBe(10);
    expect(parseQuantity('0')).toBe(0);
    expect(parseQuantity('9999999')).toBe(MAX_QUANTITY);
  });

  it('refuses what is not a whole number', () => {
    for (const bad of ['', '-3', '2.5', 'abc', '1e3']) expect(parseQuantity(bad)).toBeNull();
  });
});
