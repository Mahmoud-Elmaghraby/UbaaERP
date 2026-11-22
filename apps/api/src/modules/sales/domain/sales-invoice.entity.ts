import { Money } from '@erp-platform/shared-kernel';
import { documentTotals, type DocumentTotals, type LineTaxSnapshot } from '../../../shared/taxes/line-tax-snapshot';

/**
 * Sales Invoice (master doc §10, step 4 — Sales, Stage 5). This
 * module's first genuinely financial document — posting one (not
 * creating it — see SalesInvoicesService.post()) writes to the
 * Outbox Pattern (CLAUDE.md §2.7), not just the plain Event Bus every
 * earlier Sales stage uses. Also the document the ETA e-invoice
 * submission engine will eventually attach to
 * (claude/sales-einvoice-spike.md §6) — that engine is not built here.
 */
export type SalesInvoiceStatus = 'draft' | 'posted' | 'cancelled';

export interface SalesInvoiceLine {
  id: string;
  salesInvoiceId: string;
  salesOrderLineId: string;
  productVariantId: string;
  quantityInvoiced: number;
  unitPrice: Money;
  /** Migration 0092: amount before taxes (unit price × quantity, or backed out of a tax-inclusive price). */
  netAmount: Money;
  /** Migration 0092: the line's taxes as computed when the invoice was created. */
  taxes: LineTaxSnapshot[];
  notes: string | null;
  createdAt: Date;
  /** Unit the line is in (null = product base unit) and base units per 1 of it — migration 0079. */
  unitOfMeasureId: string | null;
  unitFactor: number;
}

export interface SalesInvoice {
  /** Migration 0130: the branch it belongs to. */
  branchId: string | null;
  id: string;
  invoiceNumber: string;
  salesOrderId: string;
  status: SalesInvoiceStatus;
  invoiceDate: string | null;
  dueDate: string | null;
  notes: string | null;
  customFields: Record<string, unknown>;
  /** Migration 0092: unit prices were entered including VAT/table tax. */
  pricesIncludeTax: boolean;
  /** Migration 0099: sales channel and the platform's order number. */
  salesChannelId: string | null;
  externalReference: string | null;
  /** Migration 0110 — the rep the invoice counts for; null = none. */
  salesRepId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Totals are derived from the lines, never stored — see migration 0045's class comment. */
export interface SalesInvoiceWithLines extends SalesInvoice, DocumentTotals {
  lines: SalesInvoiceLine[];
}

/** productVariantId is always derived server-side from salesOrderLineId. unitPrice defaults to that SO line's price when omitted. */
export interface CreateSalesInvoiceLineInput {
  salesOrderLineId: string;
  quantityInvoiced: number;
  unitPrice?: Money;
  /** Omitted = defaults (product VAT + customer withholding); [] = untaxed. */
  taxRuleIds?: string[];
  /**
   * The exact line amount when unit price × quantity would round differently
   * (POS spreads the order total over its lines to the piaster).
   */
  lineAmount?: Money;
  notes?: string | null;
}

/**
 * The alternative to a pre-existing salesOrderId — the invoice-takeover
 * orchestrator's entry point (claude/platform-flexibility-strategy.md).
 * Used only when Sales Orders is not effectively enabled for the tenant;
 * SalesInvoicesService.create() rejects this path otherwise, so a tenant
 * that keeps Sales Orders enabled can't have staff route around its own
 * configured workflow. Unlike CreateSalesInvoiceLineInput, there is no
 * existing sales order line to derive productVariantId/unitPrice from —
 * both are given directly, same shape as CreateSalesOrderLineInput.
 */
export interface CreateSalesInvoiceDirectLineInput {
  productVariantId: string;
  quantity: number;
  unitPrice: Money;
  taxRuleIds?: string[];
  notes?: string | null;
  /** Line unit (migration 0079); omitted = base unit. */
  unitOfMeasureId?: string | null;
}

export interface CreateSalesInvoiceInput {
  /** Provide this (with `lines`), OR `customerId` + `directLines` — not both. */
  salesOrderId?: string;
  lines?: CreateSalesInvoiceLineInput[];
  /** Direct-invoicing path — see CreateSalesInvoiceDirectLineInput. */
  customerId?: string;
  directLines?: CreateSalesInvoiceDirectLineInput[];
  /**
   * Required whenever a Delivery must be created behind the scenes —
   * either because Deliveries is not effectively enabled for the tenant
   * (the invoice absorbs its role, same "closest active document" rule),
   * or because the direct-invoicing path always needs one. Ignored
   * otherwise.
   */
  warehouseId?: string;
  salesChannelId?: string | null;
  externalReference?: string | null;
  /** Omitted = the order's rep, else the customer's default (when active); null = none (POS). */
  salesRepId?: string | null;
  invoiceDate?: string | null;
  dueDate?: string | null;
  pricesIncludeTax?: boolean;
  /** Default true; POS passes false (a till sale is paid in full on the spot). */
  applyCustomerWithholding?: boolean;
  notes?: string | null;
  customFields?: Record<string, unknown>;
}

/** All lines on one sales invoice must share a currency — same rule and rationale as sales_orders. */
export function assertSingleCurrency(lines: { unitPrice: Money }[]): void {
  const currencies = new Set(lines.map((l) => l.unitPrice.currency));
  if (currencies.size > 1) {
    throw new Error(
      `A sales invoice's lines must all use the same currency (found: ${[...currencies].join(', ')}).`,
    );
  }
}

/** Net, taxes and total of an invoice from its stored lines. */
export function calculateSalesInvoiceTotals(lines: readonly Pick<SalesInvoiceLine, 'netAmount' | 'taxes'>[]): DocumentTotals {
  if (lines.length === 0) throw new Error('Cannot compute a sales invoice total with zero lines.');
  return documentTotals(lines);
}

/** What the customer owes: net + table tax + VAT − withholding. */
export function calculateSalesInvoiceTotal(lines: readonly Pick<SalesInvoiceLine, 'netAmount' | 'taxes'>[]): Money {
  return calculateSalesInvoiceTotals(lines).totalAmount;
}

/**
 * A line's amount before its line and document discounts (migration 0135 — discounts posted
 * gross): the sales order line's list price × the quantity, never below the line's net (a price
 * typed above the list price is not a negative discount). Prices including tax are left net:
 * their list price carries tax the net doesn't.
 */
export function lineGrossAmount(
  net: Money,
  orderLine: { unitPrice: Money } | undefined,
  quantity: number,
  pricesIncludeTax: boolean,
): Money {
  if (!orderLine || pricesIncludeTax || orderLine.unitPrice.currency !== net.currency) return net;
  const gross = orderLine.unitPrice.multiplyByQuantity(quantity);
  return gross.greaterThan(net) ? gross : net;
}
