import { Money } from '@erp-platform/shared-kernel';
import { documentTotals, type DocumentTotals, type LineTaxSnapshot } from '../../../shared/taxes/line-tax-snapshot';
import type { ReceiptLot } from './goods-receipt.entity';
import {
  calculateDocumentTotal,
  calculateLineNetAmount,
  distributeDocumentTotalAcrossLines,
  normalizeDiscount,
  prorateDiscount,
  type Discountable,
} from '../../../shared/pricing/document-discounts';
import type { PurchaseOrderLine } from './purchase-order.entity';

/**
 * Purchase Invoice (master doc §10, step 3 — Purchases, Stage 7). This
 * codebase's first genuinely financial document — posting one (not
 * creating it — see PurchaseInvoicesService.post()) writes to the
 * Outbox Pattern (CLAUDE.md §2.7), not just the plain Event Bus every
 * earlier Purchases stage uses.
 */
export type PurchaseInvoiceStatus = 'draft' | 'posted' | 'cancelled';

/** Migration 0151 (gap #71): a line's own discount; its net_amount is after both discount levels. */
export interface PurchaseInvoiceLine extends Discountable {
  id: string;
  purchaseInvoiceId: string;
  purchaseOrderLineId: string;
  productVariantId: string;
  quantityInvoiced: number;
  unitPrice: Money;
  /** Migration 0092: amount before taxes (unit price × quantity, or backed out of a tax-inclusive price). */
  netAmount: Money;
  /** Migration 0092: the line's taxes as computed when the invoice was created. */
  taxes: LineTaxSnapshot[];
  notes: string | null;
  /** Migration 0168: the line's own expense account (service items only; null = category's / default). */
  expenseAccountId: string | null;
  createdAt: Date;
  /** Unit the line is in (null = product base unit) and base units per 1 of it — migration 0079. */
  unitOfMeasureId: string | null;
  unitFactor: number;
}

/** Migration 0151: the document-level discount, spread over the lines' nets. */
export interface PurchaseInvoice extends Discountable {
  /** The lines' currency (migration 0151) — a document-level fixed discount is in it. */
  currency: string | null;
  /** Migration 0130: the branch it belongs to. */
  branchId: string | null;
  id: string;
  invoiceNumber: string;
  supplierInvoiceNumber: string | null;
  purchaseOrderId: string;
  status: PurchaseInvoiceStatus;
  invoiceDate: string | null;
  dueDate: string | null;
  notes: string | null;
  customFields: Record<string, unknown>;
  /** Migration 0092: unit prices were entered including VAT/table tax. */
  pricesIncludeTax: boolean;
  /** Migration 0144: set once the posted invoice was cancelled by a full return (#69). */
  voided?: { date: string; reason: string; at: Date | null; by: string | null } | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Totals are derived from the lines, never stored — see migration 0038's class comment. */
export interface PurchaseInvoiceWithLines extends PurchaseInvoice, DocumentTotals {
  lines: PurchaseInvoiceLine[];
  /** Derived (gap #71): both discount levels, in the prices' terms (Σ unit price × quantity − Σ the lines' shares). */
  discountAmount: Money;
  /** Read by the edit page (gap #73); only getById() fills it. */
  source?: PurchaseInvoiceSource;
}

/** Where a draft's lines come from, so the edit page can open it as it was created (gap #73). */
export interface PurchaseInvoiceSource {
  /** A direct invoice (its own hidden order) — edited with supplierId + directLines. */
  direct: boolean;
  supplierId: string;
  /** The warehouse of the draft receipt the invoice makes when Goods Receipts is off. */
  warehouseId: string | null;
  /** Lots / serials typed per order line on that receipt. */
  lotsByPurchaseOrderLineId: Record<string, ReceiptLot[]>;
}

/** productVariantId is always derived server-side from purchaseOrderLineId. unitPrice defaults to that PO line's price when omitted. */
/** Discount fields omitted = the order line's discount (a fixed one in proportion to the quantity invoiced). */
export interface CreatePurchaseInvoiceLineInput extends Discountable {
  purchaseOrderLineId: string;
  quantityInvoiced: number;
  unitPrice?: Money;
  /** Omitted = defaults (product VAT + supplier withholding); [] = untaxed. */
  taxRuleIds?: string[];
  notes?: string | null;
  /** Service items only (migration 0168): the expense / asset account; omitted = category's, else default. */
  expenseAccountId?: string | null;
  /** Lots/serials, passed to the goods receipt created behind the scenes when Goods Receipts is off. */
  lots?: ReceiptLot[];
}

/**
 * The alternative to a pre-existing purchaseOrderId — the invoice-takeover
 * orchestrator's entry point (claude/platform-flexibility-strategy.md),
 * mirroring CreateSalesInvoiceDirectLineInput. Used only when Purchase
 * Orders is not effectively enabled for the tenant;
 * PurchaseInvoicesService.create() rejects this path otherwise. Unlike
 * CreatePurchaseInvoiceLineInput, there is no existing purchase order line
 * to derive productVariantId/unitPrice from — both are given directly,
 * same shape as CreatePurchaseOrderLineInput.
 */
export interface CreatePurchaseInvoiceDirectLineInput extends Discountable {
  productVariantId: string;
  quantityInvoiced: number;
  unitPrice: Money;
  taxRuleIds?: string[];
  notes?: string | null;
  /** See CreatePurchaseInvoiceLineInput.expenseAccountId. */
  expenseAccountId?: string | null;
  /** See CreatePurchaseInvoiceLineInput.lots. */
  lots?: ReceiptLot[];
  /** Line unit (migration 0079); omitted = base unit. */
  unitOfMeasureId?: string | null;
}

/** Document discount fields omitted = the order's (a fixed one in proportion to the share of the order invoiced). */
export interface CreatePurchaseInvoiceInput extends Discountable {
  /** Provide this (with `lines`), OR `supplierId` + `directLines` — not both. */
  purchaseOrderId?: string;
  lines?: CreatePurchaseInvoiceLineInput[];
  /** Direct-invoicing path — see CreatePurchaseInvoiceDirectLineInput. */
  supplierId?: string;
  directLines?: CreatePurchaseInvoiceDirectLineInput[];
  /**
   * Required whenever a Goods Receipt must be created behind the scenes —
   * either because Goods Receipts is not effectively enabled for the
   * tenant (the invoice absorbs its role, same "closest active document"
   * rule), or because the direct-invoicing path always needs one. Ignored
   * otherwise.
   */
  warehouseId?: string;
  supplierInvoiceNumber?: string | null;
  invoiceDate?: string | null;
  dueDate?: string | null;
  pricesIncludeTax?: boolean;
  notes?: string | null;
  customFields?: Record<string, unknown>;
}

/** Drafts carry `DRAFT-000123` until posting gives the official number (gap #73, migration 0152). */
export { DRAFT_REFERENCE_PREFIX as PURCHASE_INVOICE_DRAFT_PREFIX, hasDraftReference } from '../../../shared/numbering/draft-reference';

/** All lines on one purchase invoice must share a currency — same rule and rationale as purchase_orders. */
export function assertSingleCurrency(lines: { unitPrice: Money }[]): void {
  const currencies = new Set(lines.map((l) => l.unitPrice.currency));
  if (currencies.size > 1) {
    throw new Error(
      `A purchase invoice's lines must all use the same currency (found: ${[...currencies].join(', ')}).`,
    );
  }
}

/** Both discount levels of an invoice, in the prices' terms: Σ unit price × quantity − Σ the lines' shares. */
export function purchaseInvoiceDiscountAmount(invoice: Discountable, lines: readonly PurchaseInvoiceLine[]): Money {
  if (lines.length === 0) throw new Error('Cannot compute a purchase invoice discount with zero lines.');
  const priced = lines.map((line) => ({ ...line, quantity: line.quantityInvoiced }));
  const gross = priced.reduce((sum, line) => sum.add(line.unitPrice.multiplyByQuantity(line.quantity)), Money.zero(lines[0]!.unitPrice.currency));
  const shares = distributeDocumentTotalAcrossLines(invoice, priced).reduce((sum, share) => sum.add(share), Money.zero(gross.currency));
  return gross.subtract(shares);
}

/** Net, taxes and total of an invoice from its stored lines. */
export function calculatePurchaseInvoiceTotals(
  lines: readonly Pick<PurchaseInvoiceLine, 'netAmount' | 'taxes'>[],
): DocumentTotals {
  if (lines.length === 0) throw new Error('Cannot compute a purchase invoice total with zero lines.');
  return documentTotals(lines);
}

/** What we owe the supplier: net + table tax + VAT − the withholding we keep for the tax authority. */
export function calculatePurchaseInvoiceTotal(lines: readonly Pick<PurchaseInvoiceLine, 'netAmount' | 'taxes'>[]): Money {
  return calculatePurchaseInvoiceTotals(lines).totalAmount;
}

/**
 * The order's document discount for this invoice: a percentage as it is; a fixed amount for the share of the order's
 * subtotal (line nets) these invoice lines make up — so invoicing an order in parts discounts it once in total.
 */
export function orderDiscountForInvoice(
  order: Discountable,
  orderLines: PurchaseOrderLine[],
  invoiceLines: ({ unitPrice: Money; quantityInvoiced: number } & Discountable)[],
): Discountable {
  const normalized = normalizeDiscount(order);
  if (normalized.discountType !== 'fixed' || orderLines.length === 0 || invoiceLines.length === 0) return normalized;
  const orderSubtotal = calculateDocumentTotal({}, orderLines).subtotalAmount.toMinorUnits();
  if (orderSubtotal === 0n) return normalized;
  const invoiced = invoiceLines
    .map((line) => calculateLineNetAmount({ ...line, quantity: line.quantityInvoiced }).toMinorUnits())
    .reduce((sum, minor) => sum + minor, 0n);
  return prorateDiscount(normalized, Number(invoiced) / Number(orderSubtotal));
}
