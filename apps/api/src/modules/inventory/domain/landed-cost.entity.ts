import type { Money } from '@erp-platform/shared-kernel';

export type LandedCostAllocationMethod = 'by_quantity' | 'by_value';

export interface LandedCostAllocation {
  id: string;
  landedCostId: string;
  stockMovementId: string;
  productVariantId: string;
  locationId: string;
  warehouseId: string;
  allocatedAmount: Money;
  /**
   * The part of allocatedAmount that belonged to goods already sold — sent
   * to cost of goods sold, not to the stock value (same currency).
   */
  expensedAmount: Money;
  /** The (variant, location) average cost immediately after this allocation was applied. */
  resultingAverageCost: Money;
  /** Migration 0169: quantity on hand when it was spread (null on older rows). */
  onHandAtApply: number | null;
  createdAt: Date;
}

export interface LandedCost {
  id: string;
  totalCost: Money;
  allocationMethod: LandedCostAllocationMethod;
  referenceType: string | null;
  referenceId: string | null;
  notes: string | null;
  createdBy: string | null;
  createdAt: Date;
  allocations: LandedCostAllocation[];
  /** Migration 0169: the freight / customs bill line it comes from. */
  sourcePurchaseInvoiceLineId: string | null;
  /** That line's bill (read with the cost, for the link back). */
  sourceInvoice: { id: string; invoiceNumber: string } | null;
  voided: { date: string; reason: string; at: Date | null; by: string | null } | null;
}

export interface ApplyLandedCostInput {
  totalCost: Money;
  allocationMethod: LandedCostAllocationMethod;
  /**
   * The incoming ('in') stock movements this cost is spread across — e.g.
   * every receipt line on one purchase invoice's shipment. The share of
   * goods still on hand raises the stock value; the share of goods already
   * sold is expensed to cost of goods sold.
   */
  stockMovementIds: string[];
  referenceType?: string | null;
  referenceId?: string | null;
  notes?: string | null;
  createdBy?: string | null;
  /** A posted service line of the freight / customs bill (migration 0169). */
  sourcePurchaseInvoiceLineId?: string | null;
}
