import { Money } from '@erp-platform/shared-kernel';
import {
  calculateDocumentTotal,
  distributeDocumentTotalAcrossLines,
  type Discountable,
} from '../../../shared/pricing/document-discounts';

export type { Discountable } from '../../../shared/pricing/document-discounts';

/**
 * Purchase Order (master doc §10, step 3 — Purchases, Stage 4). The
 * formal commitment to buy from one supplier at agreed prices — either
 * converted 1:1 from a 'selected' supplier quotation, or created
 * directly when no formal RFQ was needed.
 */
export type PurchaseOrderStatus =
  | 'draft'
  | 'confirmed'
  | 'partially_received'
  | 'fully_received'
  | 'cancelled';

/** A line carries its own discount; the order a document-level one (migration 0151, gap #71). */
export interface PurchaseOrderLine extends Discountable {
  id: string;
  purchaseOrderId: string;
  productVariantId: string;
  quantity: number;
  unitPrice: Money;
  notes: string | null;
  createdAt: Date;
  /** Unit the line is in (null = product base unit) and base units per 1 of it — migration 0079. */
  unitOfMeasureId: string | null;
  unitFactor: number;
}

export interface PurchaseOrder extends Discountable {
  /** The lines' currency (migration 0151) — a document-level fixed discount is in it. */
  currency: string | null;
  /** Migration 0130: the branch it belongs to. */
  branchId: string | null;
  id: string;
  poNumber: string;
  supplierId: string;
  sourceQuotationId: string | null;
  status: PurchaseOrderStatus;
  expectedDeliveryDate: string | null;
  notes: string | null;
  customFields: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

export interface PurchaseOrderWithLines extends PurchaseOrder {
  lines: PurchaseOrderLine[];
  /** Derived, never stored: Σ line nets (line discounts applied), before the document discount. */
  subtotalAmount: Money;
  /** Derived, never stored: after both discount levels — see migration 0032's class comment. */
  totalAmount: Money;
}

export interface CreatePurchaseOrderLineInput extends Discountable {
  productVariantId: string;
  quantity: number;
  unitPrice: Money;
  notes?: string | null;
  /** Line unit (migration 0079); omitted = base unit, factor 1. */
  unitOfMeasureId?: string | null;
  unitFactor?: number;
}

/**
 * Exactly one of two shapes: give sourceQuotationId (supplierId/lines are
 * derived from that 'selected' quotation and must be omitted), or give
 * supplierId + lines directly (no RFQ involved). Enforced at runtime by
 * PurchaseOrdersService.create(), not by the type system.
 */
export interface CreatePurchaseOrderInput extends Discountable {
  /** Migration 0130: the branch (defaults from the warehouse, the source quotation, or the main branch). */
  branchId?: string | null;
  sourceQuotationId?: string | null;
  supplierId?: string;
  lines?: CreatePurchaseOrderLineInput[];
  expectedDeliveryDate?: string | null;
  notes?: string | null;
  customFields?: Record<string, unknown>;
}

/** Header + wholesale line replacement — only while still 'draft'. */
export interface UpdatePurchaseOrderInput extends Discountable {
  expectedDeliveryDate?: string | null;
  notes?: string | null;
  customFields?: Record<string, unknown>;
  lines?: CreatePurchaseOrderLineInput[];
}

/** All lines on one purchase order must share a currency (one PO, one currency — matches accounting practice). */
export function assertSingleCurrency(lines: { unitPrice: Money }[]): void {
  const currencies = new Set(lines.map((l) => l.unitPrice.currency));
  if (currencies.size > 1) {
    throw new Error(
      `A purchase order's lines must all use the same currency (found: ${[...currencies].join(', ')}).`,
    );
  }
}

/** subtotal (Σ line nets) and total (with the document discount) — the shared discount math (gap #71). */
export function calculatePurchaseOrderTotal(
  order: Discountable,
  lines: ({ unitPrice: Money; quantity: number } & Discountable)[],
): { subtotalAmount: Money; totalAmount: Money } {
  if (lines.length === 0) {
    throw new Error('Cannot compute a purchase order total with zero lines.');
  }
  return calculateDocumentTotal(order, lines);
}

/**
 * Each order line's net cost per unit of the line, after its own and its share of the document discount: what a
 * goods receipt costs the goods at by default (a trade discount lowers the cost, IAS 2). Keyed by line id.
 */
export function purchaseOrderNetUnitCosts(order: Discountable, lines: PurchaseOrderLine[]): Map<string, Money> {
  if (lines.length === 0) return new Map();
  const shares = distributeDocumentTotalAcrossLines(order, lines);
  return new Map(lines.map((line, index) => [line.id, shares[index]!.divideByQuantity(line.quantity)]));
}
