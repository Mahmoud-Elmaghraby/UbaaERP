import { randomUUID } from 'node:crypto';
import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../src/database/tenant/kysely-client';
import { PriceListsService } from '../../src/modules/sales/application/services/price-lists.service';
import { SalePricingService } from '../../src/modules/sales/application/services/sale-pricing.service';
import { variantLookupToDto } from '../../src/modules/inventory/presentation/product.mapper';
import { KyselyProductVariantRepository } from '../../src/modules/inventory/infrastructure/persistence/kysely-product-variant.repository';
import { openIntegrationDb, uniqueSuffix } from './tenant-db';

/** The server prices with the shared rules, from the customer's list and the stored variant / unit prices. */
describe('SalePricingService (integration, real Postgres)', () => {
  let db: Kysely<TenantDatabase>;
  const lists = new PriceListsService();
  const pricing = new SalePricingService(lists);

  beforeAll(() => {
    db = openIntegrationDb();
  });

  afterAll(async () => {
    await db.destroy();
  });

  async function seed() {
    const suffix = uniqueSuffix();
    const pieceId = randomUUID();
    const cartonId = randomUUID();
    const categoryId = randomUUID();
    await db
      .insertInto('units_of_measure')
      .values([
        { id: pieceId, name: `pc-${suffix}`, symbol: `pc${suffix}`, is_active: true, conversion_factor: '1' },
        { id: cartonId, name: `ctn-${suffix}`, symbol: `ctn${suffix}`, is_active: true, conversion_factor: '1' },
      ])
      .execute();
    await db.insertInto('product_categories').values({ id: categoryId, name: `Cat ${suffix}`, parent_id: null }).execute();
    const productId = randomUUID();
    await db
      .insertInto('products')
      .values({
        id: productId,
        code: `SP-${suffix}`,
        name: `Priced ${suffix}`,
        unit_of_measure_id: pieceId,
        tracking_type: 'none',
        is_active: true,
        track_variants: true,
        category_id: categoryId,
        sale_price_amount: '1000',
        sale_price_currency: 'EGP',
      })
      .execute();
    const plain = randomUUID();
    const ownPrice = randomUUID();
    await db
      .insertInto('product_variants')
      .values([
        { id: plain, product_id: productId, sku: `SPA-${suffix}`, is_active: true },
        // A variant's own price wins over the product's.
        { id: ownPrice, product_id: productId, sku: `SPB-${suffix}`, is_active: true, sale_price_amount: '1200', sale_price_currency: 'EGP' },
      ])
      .execute();
    await db
      .insertInto('product_units')
      .values({ id: randomUUID(), product_id: productId, unit_of_measure_id: cartonId, factor: '12' })
      .execute();
    return { suffix, productId, plain, ownPrice, cartonId, categoryId };
  }

  async function customer(priceListId: string | null): Promise<string> {
    const id = randomUUID();
    const suffix = uniqueSuffix();
    await db
      .insertInto('customers')
      .values({
        id, name: `C ${suffix}`, code: `C-${suffix}`, customer_type: 'business', contact_person: null, email: null, phone: null,
        address: null, tax_number: null, withholding_tax_rule_id: null, default_currency: 'EGP', payment_terms_days: null, notes: null,
        is_active: true, is_system_default: false, custom_fields: '{}', opening_balance_currency: null, opening_balance_date: null,
        price_list_id: priceListId,
      })
      .execute();
    return id;
  }

  it('prices a customer without a list at the normal price, per unit', async () => {
    const { plain, ownPrice, cartonId } = await seed();
    const { pricer, currency, priceList } = await pricing.forCustomer(db, await customer(null));
    expect(currency).toBe('EGP');
    expect(priceList).toBeNull();
    const variants = await pricing.loadVariants(db, [plain, ownPrice]);
    expect(pricer(variants.get(plain), null, '1')).toBe('1000');
    expect(pricer(variants.get(ownPrice), null, '1')).toBe('1200');
    expect(pricer(variants.get(plain), cartonId, '1')).toBe('12000');
  });

  it("uses the customer's list: variant breaks in base units, product price, then category %", async () => {
    const { suffix, productId, plain, ownPrice, cartonId, categoryId } = await seed();
    const list = await lists.save(db, null, {
      name: `Wholesale ${suffix}`,
      currency: 'EGP',
      adjustPercent: '-50',
      items: [
        { productId, productVariantId: plain, minQuantity: '0', priceAmountMinorUnits: '900' },
        { productId, productVariantId: plain, minQuantity: '24', priceAmountMinorUnits: '850' },
      ],
      categoryRules: [{ categoryId, adjustPercent: '-10' }],
    });
    const { pricer, priceList } = await pricing.forCustomer(db, await customer(list.id));
    expect(priceList?.id).toBe(list.id);
    const variants = await pricing.loadVariants(db, [plain, ownPrice]);
    expect(pricer(variants.get(plain), null, '1')).toBe('900');
    expect(pricer(variants.get(plain), cartonId, '1')).toBe('10800');
    expect(pricer(variants.get(plain), cartonId, '2')).toBe('10200');
    // No fixed price → the category's −10% beats the list's −50%, on 12.00.
    expect(pricer(variants.get(ownPrice), null, '1')).toBe('1080');
    expect(pricer(variants.get(ownPrice), cartonId, '1')).toBe('12960');
  });

  it('gap #92: a carton price of its own, breaks in cartons, offers in force today, list dates; bad rows refused', async () => {
    const { suffix, productId, plain, cartonId } = await seed();
    const list = await lists.save(db, null, {
      name: `Units ${suffix}`,
      currency: 'EGP',
      items: [
        { productId, productVariantId: plain, minQuantity: '0', priceAmountMinorUnits: '900' },
        { productId, productVariantId: plain, unitOfMeasureId: cartonId, minQuantity: '0', priceAmountMinorUnits: '9600' },
        { productId, productVariantId: plain, unitOfMeasureId: cartonId, minQuantity: '10', priceAmountMinorUnits: '9000' },
        // An offer in force now beats the regular piece price; an ended one doesn't.
        { productId, productVariantId: plain, minQuantity: '0', priceAmountMinorUnits: '800', validFrom: '2000-01-01', validTo: '2999-12-31' },
        { productId, productVariantId: plain, unitOfMeasureId: cartonId, minQuantity: '0', priceAmountMinorUnits: '1', validTo: '2001-01-01' },
      ],
    });
    expect(list.items.find((i) => i.validTo === '2999-12-31')).toMatchObject({ validFrom: '2000-01-01', unitOfMeasureId: null });
    const variants = await pricing.loadVariants(db, [plain]);
    const { pricer } = await pricing.forCustomer(db, await customer(list.id));
    expect(pricer(variants.get(plain), cartonId, '1')).toBe('9600');
    expect(pricer(variants.get(plain), cartonId, '10')).toBe('9000');
    expect(pricer(variants.get(plain), null, '1')).toBe('800');

    // A list that starts later is not in force: the normal price.
    const later = await lists.save(db, null, {
      name: `Later ${suffix}`,
      currency: 'EGP',
      validFrom: '2999-01-01',
      items: [{ productId, productVariantId: plain, minQuantity: '0', priceAmountMinorUnits: '1' }],
    });
    expect(later.validFrom).toBe('2999-01-01');
    expect((await pricing.forCustomer(db, await customer(later.id))).pricer(variants.get(plain), null, '1')).toBe('1000');

    const base = { productId, productVariantId: plain, minQuantity: '0', priceAmountMinorUnits: '700' };
    await expect(
      lists.save(db, null, { name: `Dup ${suffix}`, currency: 'EGP', items: [{ ...base, validFrom: '2030-01-01', validTo: '2030-01-31' }, { ...base, validFrom: '2030-01-15' }] }),
    ).rejects.toMatchObject({ code: 'PRICE_LIST.DUPLICATE_ITEM' });
    await expect(
      lists.save(db, null, { name: `Unit ${suffix}`, currency: 'EGP', items: [{ ...base, unitOfMeasureId: randomUUID() }] }),
    ).rejects.toMatchObject({ code: 'PRICE_LIST.UNIT_NOT_OF_PRODUCT' });
    await expect(
      lists.save(db, null, { name: `Dates ${suffix}`, currency: 'EGP', validFrom: '2030-02-01', validTo: '2030-01-01', items: [] }),
    ).rejects.toMatchObject({ code: 'PRICE_LIST.INVALID_DATES' });
  });

  it('loads only the asked variants, and an unknown customer is not found', async () => {
    const { plain } = await seed();
    expect([...(await pricing.loadVariants(db, [plain])).keys()]).toEqual([plain]);
    expect((await pricing.loadVariants(db, [])).size).toBe(0);
    await expect(pricing.forCustomer(db, randomUUID())).rejects.toMatchObject({ code: 'CUSTOMER.NOT_FOUND' });
  });

  it('loads the same pricing data as the variant lookup the web prices with', async () => {
    await seed();
    const lookup = (await new KyselyProductVariantRepository().listLookup(db)).map(variantLookupToDto);
    const loaded = await pricing.loadVariants(db);
    expect(loaded.size).toBe(lookup.length);
    for (const dto of lookup) {
      expect(loaded.get(dto.id)).toEqual({
        id: dto.id,
        productId: dto.productId,
        categoryId: dto.categoryId,
        salePrice: dto.salePrice,
        purchasePrice: dto.purchasePrice,
        units: dto.units.map((unit) => ({
          unitOfMeasureId: unit.unitOfMeasureId,
          factor: unit.factor,
          salePrice: unit.salePrice,
          purchasePrice: unit.purchasePrice,
        })),
      });
    }
  });
});
