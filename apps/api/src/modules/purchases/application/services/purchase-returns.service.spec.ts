import { Money } from '@erp-platform/shared-kernel';
import type { GoodsReceiptLine } from '../../domain/goods-receipt.entity';
import { normalizeReturnLots, uninvoicedPart } from './purchase-returns.service';

// Pulls in Prisma (not generated in unit runs); uninvoicedPart() never uses it.
jest.mock('../../../../shared/plans/feature-availability.service', () => ({ FeatureAvailabilityService: class {} }));

const receiptLine = (quantityReceived: number, unitCost: Money, unitFactor = 1) =>
  ({ id: 'grl1', quantityReceived, unitCost, unitFactor }) as unknown as GoodsReceiptLine;

describe('uninvoicedPart (purchase return before invoicing)', () => {
  it('values the never-invoiced part at the receipt line frozen rate', () => {
    // 10 cartons × 12 received at 120 USD/carton, rate 48 → 57,600 EGP for 120 pieces; 30 pieces returned, 6 invoiced.
    expect(uninvoicedPart(30, 6, receiptLine(10, Money.fromMinorUnits(12_000n, 'USD'), 12), '48', 'EGP')).toEqual({
      uninvoicedBaseQuantity: 24,
      uninvoicedReceiptValue: { amountMinorUnits: '1152000', currency: 'EGP' },
    });
  });

  it('nothing when the whole return was invoiced, or the receipt has no frozen rate', () => {
    expect(uninvoicedPart(5, 5, receiptLine(10, Money.fromMinorUnits(100n, 'EGP')), null, 'EGP')).toEqual({});
    expect(uninvoicedPart(5, 0, receiptLine(10, Money.fromMinorUnits(100n, 'USD')), null, 'EGP')).toEqual({});
  });
});

describe('normalizeReturnLots (gap #72)', () => {
  it('merges the same lot, and must add up to the line quantity', () => {
    expect(normalizeReturnLots([{ lotNumber: ' A1 ', quantity: 2 }, { lotNumber: 'A1', quantity: 1 }, { lotNumber: 'B', quantity: 2 }], 5, 1, 'lot', 1)).toEqual([
      { lotNumber: 'A1', quantity: 3 },
      { lotNumber: 'B', quantity: 2 },
    ]);
    expect(() => normalizeReturnLots([{ lotNumber: 'A1', quantity: 2 }], 5, 1, 'lot', 1)).toThrow(expect.objectContaining({ code: 'PURCHASE_RETURN.LOTS_QUANTITY_MISMATCH' }));
  });

  it('lot items may leave the lots to Inventory; serial items must name them, one unit each', () => {
    expect(normalizeReturnLots([], 4, 1, 'lot', 1)).toEqual([]);
    expect(() => normalizeReturnLots([], 2, 1, 'serial', 2)).toThrow(expect.objectContaining({ code: 'PURCHASE_RETURN.SERIALS_REQUIRED' }));
    expect(() => normalizeReturnLots([{ lotNumber: 'S1', quantity: 2 }], 2, 1, 'serial', 2)).toThrow(expect.objectContaining({ code: 'PURCHASE_RETURN.SERIAL_QUANTITY_ONE' }));
    expect(normalizeReturnLots([{ lotNumber: 'S1', quantity: 1 }, { lotNumber: 'S2', quantity: 1 }], 2, 1, 'serial', 2)).toHaveLength(2);
  });

  it('untracked items carry no lots', () => {
    expect(() => normalizeReturnLots([{ lotNumber: 'X', quantity: 1 }], 1, 1, 'none', 1)).toThrow(expect.objectContaining({ code: 'PURCHASE_RETURN.LOTS_NOT_TRACKED' }));
  });
});
