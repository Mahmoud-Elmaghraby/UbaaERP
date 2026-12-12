import { Money } from '@erp-platform/shared-kernel';
import { candidateKey, priceCart, type PricedUnitCandidate } from './cart-pricing';

const egp = (n: number) => Money.fromMinorUnits(n, 'EGP');
const candidate = (over: Partial<PricedUnitCandidate> = {}): PricedUnitCandidate => ({
  itemId: 'i1',
  variantId: 'v1',
  unitId: 'u1',
  itemName: 'Chocolate',
  unitName: 'carton',
  listPrice: null,
  defaultPrice: null,
  ...over,
});
const line = (over = {}) => ({ itemId: 'i1', variantId: 'v1', unitId: 'u1', quantity: 3, note: null, ...over });

describe('priceCart', () => {
  it("prefers the customer's list price over the default price", () => {
    const map = new Map([[candidateKey('v1', 'u1'), candidate({ listPrice: egp(1250), defaultPrice: egp(1500) })]]);
    const result = priceCart([line()], map);
    expect(result.lines[0].unitPrice.equals(egp(1250))).toBe(true);
    expect(result.lines[0].lineTotal.equals(egp(3750))).toBe(true);
    expect(result.total?.equals(egp(3750))).toBe(true);
  });

  it('falls back to the default price, and sums lines exactly in minor units', () => {
    const map = new Map([
      [candidateKey('v1', 'u1'), candidate({ defaultPrice: egp(333) })],
      [candidateKey('v2', 'u2'), candidate({ itemId: 'i2', variantId: 'v2', unitId: 'u2', listPrice: egp(10) })],
    ]);
    const result = priceCart([line(), line({ itemId: 'i2', variantId: 'v2', unitId: 'u2', quantity: 7 })], map);
    expect(result.total?.toMinorUnits()).toBe(1069n);
  });

  it('reports missing items, mismatched item ids and unpriced units instead of pricing them', () => {
    const map = new Map([[candidateKey('v1', 'u1'), candidate()]]);
    const result = priceCart([line(), line({ itemId: 'other' }), line({ variantId: 'gone' })], map);
    expect(result.lines).toEqual([]);
    expect(result.total).toBeNull();
    expect(result.unavailable.map((u) => u.reason)).toEqual(['no_price', 'not_found', 'not_found']);
  });
});
