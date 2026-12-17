import { adjustFactor, buildPricer, normalPriceMinor, type PricingList, type PricingVariant } from './pricer';

const CARTON = 'unit-carton';
const PACK = 'unit-pack';
const HALF = 'unit-half';

function variant(overrides: Partial<PricingVariant> = {}): PricingVariant {
  return {
    id: 'v1',
    productId: 'p1',
    categoryId: 'cat-a',
    salePrice: { amountMinorUnits: '1000', currency: 'EGP' }, // 10.00
    purchasePrice: { amountMinorUnits: '700', currency: 'EGP' },
    units: [
      { unitOfMeasureId: CARTON, factor: 12, salePrice: null, purchasePrice: null },
      { unitOfMeasureId: PACK, factor: 6, salePrice: { amountMinorUnits: '5500', currency: 'EGP' }, purchasePrice: null },
      { unitOfMeasureId: HALF, factor: 0.5, salePrice: null, purchasePrice: null },
    ],
    ...overrides,
  };
}

function list(overrides: Partial<PricingList> = {}): PricingList {
  return { isActive: true, currency: 'EGP', adjustPercent: '0', categoryAdjust: {}, items: [], ...overrides };
}

describe('adjustFactor', () => {
  it.each([
    ['0', null],
    ['', null],
    [undefined, null],
    ['15', '1.1500'],
    ['-12.5', '0.8750'],
    ['-100', '0'],
    ['-150', '0'],
    ['0.01', '1.0001'],
    ['1000', '11.0000'],
  ])('%p → %p', (percent, expected) => {
    expect(adjustFactor(percent as string | undefined)).toBe(expected);
  });

  it('rejects more than two decimals and non-numbers', () => {
    expect(() => adjustFactor('1.234')).toThrow();
    expect(() => adjustFactor('abc')).toThrow();
  });
});

describe('normalPriceMinor (no price list)', () => {
  const pricer = buildPricer(null, 'EGP');

  it('base unit: the variant price', () => {
    expect(pricer(variant(), null, '1')).toBe('1000');
    expect(pricer(variant(), undefined, '')).toBe('1000');
  });

  it("a unit's own sale price wins over the factor", () => {
    expect(pricer(variant(), PACK, '1')).toBe('5500');
  });

  it('otherwise the base price × the unit factor (fractional factors round half up)', () => {
    expect(pricer(variant(), CARTON, '1')).toBe('12000');
    expect(pricer(variant({ salePrice: { amountMinorUnits: '1001', currency: 'EGP' } }), HALF, '1')).toBe('501');
  });

  it('an unknown unit id means the base unit', () => {
    expect(pricer(variant(), 'unit-missing', '1')).toBe('1000');
  });

  it('a price in another currency is no price; an empty document currency accepts any', () => {
    expect(buildPricer(null, 'USD')(variant(), null, '1')).toBeNull();
    expect(buildPricer(null, 'USD')(variant(), CARTON, '1')).toBeNull();
    expect(buildPricer(null, '')(variant(), CARTON, '1')).toBe('12000');
  });

  it('no price set → null; no variant → null', () => {
    expect(pricer(variant({ salePrice: null }), null, '1')).toBeNull();
    expect(pricer(variant({ salePrice: null }), CARTON, '1')).toBeNull();
    expect(pricer(variant({ salePrice: null }), PACK, '1')).toBe('5500');
    expect(pricer(undefined, null, '1')).toBeNull();
  });

  it('purchase kind uses purchase prices', () => {
    expect(buildPricer(null, 'EGP', 'purchase')(variant(), CARTON, '1')).toBe('8400');
    expect(normalPriceMinor(variant(), PACK, 'purchase', 'EGP')).toBe('4200');
  });
});

describe('buildPricer with a price list', () => {
  const breaks = list({
    items: [
      { productId: 'p1', productVariantId: 'v1', minQuantity: '0', priceAmountMinorUnits: '900' },
      { productId: 'p1', productVariantId: 'v1', minQuantity: '24', priceAmountMinorUnits: '850' },
      { productId: 'p1', productVariantId: 'v1', minQuantity: '100', priceAmountMinorUnits: '800' },
      { productId: 'p1', productVariantId: null, minQuantity: '0', priceAmountMinorUnits: '950' },
    ],
  });

  it('variant fixed price at the highest break the quantity reaches', () => {
    const pricer = buildPricer(breaks, 'EGP');
    expect(pricer(variant(), null, '1')).toBe('900');
    expect(pricer(variant(), null, '23.999')).toBe('900');
    expect(pricer(variant(), null, '24')).toBe('850');
    expect(pricer(variant(), null, '99')).toBe('850');
    expect(pricer(variant(), null, '100')).toBe('800');
  });

  it('breaks are in base units: quantity × unit factor; the price × the factor', () => {
    const pricer = buildPricer(breaks, 'EGP');
    expect(pricer(variant(), CARTON, '1')).toBe('10800'); // 12 base → 900 × 12
    expect(pricer(variant(), CARTON, '2')).toBe('10200'); // 24 base → 850 × 12
    expect(pricer(variant(), CARTON, '9')).toBe('9600'); // 108 base ≥ 100 → 800 × 12
  });

  it('a fixed list price beats the unit own price', () => {
    expect(buildPricer(breaks, 'EGP')(variant(), PACK, '1')).toBe('5400'); // 900 × 6
  });

  it('empty, invalid, zero or negative quantity counts as one unit; "," is a decimal mark', () => {
    const pricer = buildPricer(breaks, 'EGP');
    expect(pricer(variant(), CARTON, '')).toBe('10800');
    expect(pricer(variant(), CARTON, 'x')).toBe('10800');
    expect(pricer(variant(), CARTON, '0')).toBe('10800');
    expect(pricer(variant(), CARTON, '-5')).toBe('10800');
    expect(pricer(variant(), null, '23,5')).toBe('900');
    expect(pricer(variant(), null, '24,0')).toBe('850');
  });

  it('product-wide price when the variant has none; minimum not reached → falls through', () => {
    const productOnly = list({
      adjustPercent: '-10',
      items: [{ productId: 'p1', productVariantId: null, minQuantity: '10', priceAmountMinorUnits: '950' }],
    });
    const pricer = buildPricer(productOnly, 'EGP');
    expect(pricer(variant({ id: 'v2' }), null, '10')).toBe('950');
    expect(pricer(variant({ id: 'v2' }), null, '9')).toBe('900'); // general −10%
  });

  it('category % beats the general %, on the normal price in the unit', () => {
    const rules = list({ adjustPercent: '-10', categoryAdjust: { 'cat-a': '15' } });
    const pricer = buildPricer(rules, 'EGP');
    expect(pricer(variant(), null, '1')).toBe('1150');
    expect(pricer(variant(), PACK, '1')).toBe('6325');
    expect(pricer(variant({ categoryId: 'cat-b' }), null, '1')).toBe('900');
    expect(pricer(variant({ categoryId: null }), CARTON, '1')).toBe('10800');
  });

  it('a category rule of 0% cancels the general %', () => {
    const pricer = buildPricer(list({ adjustPercent: '-10', categoryAdjust: { 'cat-a': '0' } }), 'EGP');
    expect(pricer(variant(), null, '1')).toBe('1000');
  });

  it('percent rounding is half up to a minor unit; −100% is free', () => {
    const odd = variant({ salePrice: { amountMinorUnits: '333', currency: 'EGP' } });
    expect(buildPricer(list({ adjustPercent: '-12.5' }), 'EGP')(odd, null, '1')).toBe('291'); // 291.375
    expect(buildPricer(list({ adjustPercent: '50' }), 'EGP')(odd, null, '1')).toBe('500'); // 499.5
    expect(buildPricer(list({ adjustPercent: '-100' }), 'EGP')(odd, null, '1')).toBe('0');
  });

  it('no normal price → null even with a %', () => {
    expect(buildPricer(list({ adjustPercent: '-10' }), 'EGP')(variant({ salePrice: null }), null, '1')).toBeNull();
  });

  it('an inactive list or a list in another currency is ignored', () => {
    expect(buildPricer({ ...breaks, isActive: false }, 'EGP')(variant(), null, '1')).toBe('1000');
    expect(buildPricer({ ...breaks, currency: 'USD' }, 'EGP')(variant(), null, '1')).toBe('1000');
    expect(buildPricer(breaks, '')(variant(), null, '1')).toBe('900');
  });

  it('supplier lists fall back to the purchase price', () => {
    expect(buildPricer(list({ adjustPercent: '-10' }), 'EGP', 'purchase')(variant(), null, '1')).toBe('630');
  });

  it('string factors and fractional breaks are exact', () => {
    const v = variant({ units: [{ unitOfMeasureId: HALF, factor: '0.5', salePrice: null, purchasePrice: null }] });
    const pricer = buildPricer(
      list({ items: [{ productId: 'p1', productVariantId: 'v1', minQuantity: '1.5', priceAmountMinorUnits: '901' }] }),
      'EGP',
    );
    expect(pricer(v, HALF, '3')).toBe('451'); // 1.5 base reaches the break; 901 × 0.5 = 450.5 → 451
    expect(pricer(v, HALF, '2.999')).toBe('500'); // 1.4995 base: below → normal 1000 × 0.5
  });

  it('no variant → null', () => {
    expect(buildPricer(breaks, 'EGP')(undefined, null, '1')).toBeNull();
  });
});

describe('buildPricer: prices per unit and dates (gap #92)', () => {
  const item = (o: Partial<PricingList['items'][number]>) => ({
    productId: 'p1',
    productVariantId: 'v1',
    minQuantity: '0',
    priceAmountMinorUnits: '900',
    ...o,
  });
  const onDate = (l: PricingList, date: string) => buildPricer(l, 'EGP', 'sale', { date });

  it('a carton price in the list wins over N × the piece price; its breaks count cartons', () => {
    const l = list({
      items: [
        item({}),
        item({ unitOfMeasureId: CARTON, priceAmountMinorUnits: '9600' }),
        item({ unitOfMeasureId: CARTON, minQuantity: '10', priceAmountMinorUnits: '9000' }),
      ],
    });
    const pricer = onDate(l, '2026-12-17');
    expect(pricer(variant(), CARTON, '1')).toBe('9600');
    expect(pricer(variant(), CARTON, '10')).toBe('9000');
    expect(pricer(variant(), null, '1')).toBe('900');
    // A unit with no list price of its own: the piece price × its factor.
    expect(pricer(variant(), HALF, '1')).toBe('450');
  });

  it('a product-wide unit price applies to every variant', () => {
    const l = list({ items: [item({ productVariantId: null, unitOfMeasureId: CARTON, priceAmountMinorUnits: '9500' })] });
    expect(onDate(l, '2026-12-17')(variant(), CARTON, '2')).toBe('9500');
  });

  it('a dated offer wins while in force; outside its dates the regular price applies', () => {
    const l = list({ items: [item({}), item({ priceAmountMinorUnits: '800', validFrom: '2026-12-01', validTo: '2026-12-31' })] });
    expect(onDate(l, '2026-12-17')(variant(), null, '1')).toBe('800');
    expect(onDate(l, '2026-12-31')(variant(), null, '1')).toBe('800');
    expect(onDate(l, '2027-01-01')(variant(), null, '1')).toBe('900');
    expect(onDate(l, '2026-11-30')(variant(), null, '1')).toBe('900');
  });

  it('a list outside its own dates is ignored (normal price)', () => {
    const l = list({ items: [item({})], validFrom: '2027-01-01', validTo: null });
    expect(onDate(l, '2026-12-17')(variant(), null, '1')).toBe('1000');
    expect(onDate(l, '2027-01-01')(variant(), null, '1')).toBe('900');
  });
});
