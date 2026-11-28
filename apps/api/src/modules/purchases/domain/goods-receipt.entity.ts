import { Money } from '@erp-platform/shared-kernel';

/**
 * Goods Receipt (master doc §10, step 3 — Purchases, Stage 5). Records
 * physical receipt of goods against a purchase order. Confirming one
 * (not creating it — see GoodsReceiptsService.confirm()) is what
 * actually moves stock, via the Event Bus (CLAUDE.md §2.6) — never a
 * direct call into Inventory.
 */
export type GoodsReceiptStatus = 'draft' | 'confirmed' | 'cancelled';

/**
 * How a received quantity splits across lots/serials (migration 0077).
 * Required for lot/serial-tracked items; empty for everything else.
 */
export interface ReceiptLot {
  lotNumber: string;
  /** ISO date (YYYY-MM-DD) or null when the lot has no expiry. */
  expiryDate: string | null;
  quantity: number;
}

export interface GoodsReceiptLine {
  id: string;
  goodsReceiptId: string;
  purchaseOrderLineId: string;
  productVariantId: string;
  quantityReceived: number;
  unitCost: Money;
  notes: string | null;
  lots: ReceiptLot[];
  createdAt: Date;
  /** Unit the line is in (null = product base unit) and base units per 1 of it — migration 0079. */
  unitOfMeasureId: string | null;
  unitFactor: number;
}

export interface GoodsReceipt {
  id: string;
  receiptNumber: string;
  purchaseOrderId: string;
  warehouseId: string;
  status: GoodsReceiptStatus;
  receivedDate: string | null;
  /**
   * Tenant-currency units per 1 unit of the order's currency (migration
   * 0081). Typed by the user, or frozen at confirm from the effective rate;
   * null for a tenant-currency receipt.
   */
  exchangeRate: string | null;
  /** Migration 0103 — set when a purchase invoice made this receipt (direct invoicing). */
  sourcePurchaseInvoiceId: string | null;
  notes: string | null;
  customFields: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

export interface GoodsReceiptWithLines extends GoodsReceipt {
  lines: GoodsReceiptLine[];
}

/**
 * productVariantId is deliberately not part of this input — it's always
 * derived server-side from purchaseOrderLineId, so a receipt line can
 * never point at a different product than the PO line it claims to
 * fulfil. unitCost defaults to the PO line's unit price when omitted
 * (see GoodsReceiptsService.create()).
 */
export interface CreateGoodsReceiptLineInput {
  purchaseOrderLineId: string;
  quantityReceived: number;
  unitCost?: Money;
  notes?: string | null;
  lots?: ReceiptLot[];
}

export interface CreateGoodsReceiptInput {
  purchaseOrderId: string;
  warehouseId: string;
  lines: CreateGoodsReceiptLineInput[];
  receivedDate?: string | null;
  /** Optional rate for a foreign-currency order; else the effective rate is used at confirm. */
  exchangeRate?: string | null;
  notes?: string | null;
  customFields?: Record<string, unknown>;
  /** Direct invoicing only: the invoice this receipt belongs to (confirmed/cancelled with it). */
  sourcePurchaseInvoiceId?: string | null;
  /**
   * Direct invoicing only: the number of the draft receipt this one replaces when its invoice is edited (gap #73) —
   * kept, so editing a draft never burns a receipt number.
   */
  keepReceiptNumber?: string;
}
