import type { SfItemDto } from '@erp-platform/contracts';
import { chosenUnit, sellableUnits } from '../unit-pick';

const price = { amountMinorUnits: '1000', currency: 'EGP' };
const unit = (id: string, isDefault: boolean, priced = true) => ({ id, name: id, factor: 1, isDefault, price: priced ? price : null });
const item = (variantId: string, units: SfItemDto['units']): SfItemDto =>
  ({ id: `i-${variantId}`, categoryId: null, variantId, name: variantId, description: null, imageUrl: null, featured: false, units }) as SfItemDto;

describe('chosenUnit', () => {
  const a = item('va', [unit('piece', false), unit('box', true), unit('carton', false, false)]);
  const b = item('vb', [unit('bag', false), unit('sack', false)]);

  it('starts on the default sellable unit, else the first', () => {
    expect(chosenUnit(a, null)?.id).toBe('box');
    expect(chosenUnit(b, null)?.id).toBe('bag');
  });

  it('keeps the unit the customer picked on this item', () => {
    expect(chosenUnit(a, { variantId: 'va', unitId: 'piece' })?.id).toBe('piece');
  });

  it('ignores a pick made on another item (a recycled grid card)', () => {
    expect(chosenUnit(b, { variantId: 'va', unitId: 'piece' })?.id).toBe('bag');
  });

  it('never chooses a unit without a price', () => {
    expect(chosenUnit(a, { variantId: 'va', unitId: 'carton' })?.id).toBe('box');
    expect(sellableUnits(a).map((u) => u.id)).toEqual(['piece', 'box']);
    expect(chosenUnit(item('vc', [unit('x', true, false)]), null)).toBeNull();
  });
});
