import { Money } from '@erp-platform/shared-kernel';
import { purchaseOrderNetUnitCosts, type PurchaseOrderLine } from './purchase-order.entity';
import { orderDiscountForInvoice, purchaseInvoiceDiscountAmount, type PurchaseInvoiceLine } from './purchase-invoice.entity';
import { distributeDocumentTotalAcrossLines, hasDiscountFields, normalizeDiscount, prorateDiscount } from '../../../shared/pricing/document-discounts';

/** Purchase discounts (gap #71, migration 0151): line + document, percentage or fixed, a trade discount lowers cost. */
const egp = (minor: number) => Money.fromMinorUnits(BigInt(minor), 'EGP');

function orderLine(id: string, quantity: number, unitPriceMinor: number, discount: Partial<PurchaseOrderLine> = {}): PurchaseOrderLine {
  return {
    id,
    purchaseOrderId: 'po',
    productVariantId: `v-${id}`,
    quantity,
    unitPrice: egp(unitPriceMinor),
    notes: null,
    createdAt: new Date(),
    unitOfMeasureId: null,
    unitFactor: 1,
    discountType: null,
    discountPercentage: null,
    discountFixedAmount: null,
    ...discount,
  };
}

function invoiceLine(id: string, quantity: number, unitPriceMinor: number, discount: Partial<PurchaseInvoiceLine> = {}): PurchaseInvoiceLine {
  return {
    id,
    purchaseInvoiceId: 'pi',
    purchaseOrderLineId: `pol-${id}`,
    productVariantId: `v-${id}`,
    quantityInvoiced: quantity,
    unitPrice: egp(unitPriceMinor),
    netAmount: egp(0),
    taxes: [],
    notes: null,
    expenseAccountId: null,
    createdAt: new Date(),
    unitOfMeasureId: null,
    unitFactor: 1,
    discountType: null,
    discountPercentage: null,
    discountFixedAmount: null,
    ...discount,
  };
}

describe('purchase discounts', () => {
  it('a goods receipt costs each line at its net after its own and its share of the order discount', () => {
    // 10 × 100.00 with 10% off = 900.00; 5 × 200.00 = 1,000.00; order discount 190.00 fixed → 1,710.00 total.
    const lines = [orderLine('a', 10, 10000, { discountType: 'percentage', discountPercentage: 10 }), orderLine('b', 5, 20000)];
    const costs = purchaseOrderNetUnitCosts({ discountType: 'fixed', discountFixedAmount: egp(19000) }, lines);
    // Shares: 900 × 1710 / 1900 = 810.00 → 81.00 a unit; 1000 × 1710 / 1900 = 900.00 → 180.00 a unit.
    expect(costs.get('a')!.toMinorUnits()).toBe(8100n);
    expect(costs.get('b')!.toMinorUnits()).toBe(18000n);
  });

  it('with no discount the receipt cost is the order price', () => {
    const costs = purchaseOrderNetUnitCosts({}, [orderLine('a', 3, 1250)]);
    expect(costs.get('a')!.toMinorUnits()).toBe(1250n);
  });

  it('a free (bonus) line at 100% enters stock at zero cost, lowering the average', () => {
    const costs = purchaseOrderNetUnitCosts({}, [orderLine('a', 10, 5000), orderLine('bonus', 1, 5000, { discountType: 'percentage', discountPercentage: 100 })]);
    expect(costs.get('a')!.toMinorUnits()).toBe(5000n);
    expect(costs.get('bonus')!.toMinorUnits()).toBe(0n);
  });

  it('the document discount spreads over the lines to the minor unit', () => {
    const shares = distributeDocumentTotalAcrossLines({ discountType: 'percentage', discountPercentage: 7 }, [
      { unitPrice: egp(333), quantity: 1 },
      { unitPrice: egp(333), quantity: 1 },
      { unitPrice: egp(334), quantity: 1 },
    ]);
    expect(shares.reduce((sum, m) => sum + m.toMinorUnits(), 0n)).toBe(930n); // 1,000 × 93%
  });

  it('invoicing part of an order takes its document discount in proportion: a percentage stays, a fixed amount shrinks', () => {
    const orderLines = [orderLine('a', 10, 10000), orderLine('b', 10, 10000)]; // subtotal 2,000.00
    const half = [{ unitPrice: egp(10000), quantityInvoiced: 10 }]; // 1,000.00 of it
    expect(orderDiscountForInvoice({ discountType: 'percentage', discountPercentage: 5 }, orderLines, half)).toEqual({
      discountType: 'percentage',
      discountPercentage: 5,
      discountFixedAmount: null,
    });
    const fixed = orderDiscountForInvoice({ discountType: 'fixed', discountFixedAmount: egp(20000) }, orderLines, half);
    expect(fixed.discountFixedAmount!.toMinorUnits()).toBe(10000n); // 200.00 × ½
  });

  it("an invoice's discount amount is both levels in the prices' terms", () => {
    const lines = [invoiceLine('a', 10, 10000, { discountType: 'percentage', discountPercentage: 10 }), invoiceLine('b', 5, 20000)];
    // Gross 2,000.00; after line discount 1,900.00; document 190.00 → 1,710.00: discount 290.00.
    expect(purchaseInvoiceDiscountAmount({ discountType: 'fixed', discountFixedAmount: egp(19000) }, lines).toMinorUnits()).toBe(29000n);
    expect(purchaseInvoiceDiscountAmount({}, [invoiceLine('c', 2, 500)]).toMinorUnits()).toBe(0n);
  });

  it('normalizes and prorates request discounts', () => {
    expect(hasDiscountFields({})).toBe(false);
    expect(hasDiscountFields({ discountType: null })).toBe(true); // explicitly "no discount"
    expect(normalizeDiscount({ discountType: 'percentage', discountPercentage: 12.5, discountFixedAmount: egp(1) })).toEqual({
      discountType: 'percentage',
      discountPercentage: 12.5,
      discountFixedAmount: null,
    });
    expect(prorateDiscount({ discountType: 'fixed', discountFixedAmount: egp(1000) }, 0.3).discountFixedAmount!.toMinorUnits()).toBe(300n);
    expect(prorateDiscount({ discountType: 'fixed', discountFixedAmount: egp(1000) }, 2).discountFixedAmount!.toMinorUnits()).toBe(1000n);
  });

  it('a fixed discount above what it discounts is refused', () => {
    expect(() => distributeDocumentTotalAcrossLines({ discountType: 'fixed', discountFixedAmount: egp(5000) }, [{ unitPrice: egp(1000), quantity: 2 }])).toThrow();
  });
});
