import type { PrintResponseDto } from '@erp-platform/contracts';
import type { Money } from '@erp-platform/shared-kernel';
import { DEFAULT_PRICE_LIST_REF } from '../../database/tenant/kysely-client';

/**
 * What the storefront needs from a source system (plan §3). Source-neutral: Ubaa is the first implementation, a
 * sheet-based one may follow. All ids are the source's own, as strings. Money is always the Money VO
 * (CLAUDE.md §2.5) — prices come from the source already resolved per variant and unit; the storefront applies no
 * pricing rule of its own.
 */
export interface SourceCategory {
  sourceId: string;
  parentSourceId: string | null;
  name: string;
  active: boolean;
}

export interface SourceUnit {
  /** null = the item's base unit. */
  sourceUnitId: string | null;
  name: string;
  factor: number;
  isDefault: boolean;
}

export interface SourceVariant {
  sourceId: string;
  name: string;
  sku: string | null;
  barcode: string | null;
  attributes: Record<string, string>;
  active: boolean;
}

export interface SourceItem {
  sourceId: string;
  categorySourceId: string | null;
  name: string;
  description: string | null;
  imageUrl: string | null;
  active: boolean;
  units: SourceUnit[];
  variants: SourceVariant[];
  updatedAt: Date;
}

export interface CatalogDelta {
  categories: SourceCategory[];
  items: SourceItem[];
}

/** The source's own default prices, as a price list ref. */
export const DEFAULT_PRICE_LIST = DEFAULT_PRICE_LIST_REF;

export interface SourcePrice {
  variantSourceId: string;
  sourceUnitId: string | null;
  price: Money;
}

export interface SourceBranch {
  sourceId: string;
  name: string;
  active: boolean;
}

export interface SourceCustomer {
  sourceCustomerId: string;
  name: string;
  phone: string | null;
}

export interface CustomerContext {
  sourceCustomerId: string;
  name: string;
  /** null = the source's default prices. */
  priceListRef: string | null;
  creditLimit: Money | null;
  balance: Money;
  /** The customer's own storefront minimum, else the shop's; null = none. */
  minimumOrder: Money | null;
  /** The shop's credit rules and what the source already counts besides the balance (confirmed, not invoiced). */
  credit: {
    mode: 'off' | 'warn' | 'block';
    committed: Money;
    overdueMode: 'off' | 'warn' | 'block';
    overdueCount: number;
    overdueAmount: Money;
  };
  active: boolean;
}

/** What moved a customer's balance, in the storefront's own words; anything else the source has is `other`. */
export type StatementKind = 'opening_balance' | 'invoice' | 'credit_note' | 'payment' | 'payment_void' | 'cheque_bounced' | 'other';

export interface StatementRow {
  /** YYYY-MM-DD. */
  date: string;
  kind: StatementKind;
  number: string;
  dueDate: string | null;
  /** Raises what the customer owes. */
  debit: Money;
  /** Lowers it. */
  credit: Money;
  balance: Money;
}

export interface CustomerStatement {
  from: string | null;
  to: string | null;
  openingBalance: Money;
  rows: StatementRow[];
  totalDebit: Money;
  totalCredit: Money;
  closingBalance: Money;
}

export interface OpenInvoice {
  sourceInvoiceId: string;
  number: string;
  invoiceDate: string | null;
  dueDate: string | null;
  total: Money;
  outstanding: Money;
  overdueDays: number;
}

export interface OutboundOrderLine {
  variantSourceId: string;
  sourceUnitId: string | null;
  quantity: number;
  note: string | null;
}

export interface OutboundOrder {
  number: string;
  sourceCustomerId: string;
  branchSourceId: string;
  notes: string | null;
  lines: OutboundOrderLine[];
}

export type SourceOrderState = 'draft' | 'confirmed' | 'partially_delivered' | 'fully_delivered' | 'cancelled';

export interface SourceOrderStatus {
  sourceOrderId: string;
  number: string;
  state: SourceOrderState;
  invoiced: boolean;
}

export interface WebhookEvent {
  eventId: string;
  type: string;
  occurredAt: Date;
  order: SourceOrderStatus;
  payload: unknown;
}

/** A source refused or failed the call. `retryable` false = retrying the same request will not help. */
export class ConnectorError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly code = 'connector_error',
  ) {
    super(message);
  }
}

export interface StorefrontConnector {
  /** Everything changed since `since` (all of it when omitted). */
  syncCatalog(since?: Date): Promise<CatalogDelta>;
  /** Every price of one price list (DEFAULT_PRICE_LIST for the source's defaults). */
  syncPrices(priceListRef: string): Promise<SourcePrice[]>;
  listBranches(): Promise<SourceBranch[]>;
  searchCustomers(query: string): Promise<SourceCustomer[]>;
  /** null when the source has no such customer. */
  getCustomerContext(sourceCustomerId: string): Promise<CustomerContext | null>;
  /** The customer's statement for a period (YYYY-MM-DD ends, both optional). */
  getStatement(sourceCustomerId: string, period: { from?: string; to?: string }): Promise<CustomerStatement>;
  /** Posted invoices the customer still owes on, oldest first. */
  listOpenInvoices(sourceCustomerId: string): Promise<OpenInvoice[]>;
  /** One order's posted invoices, oldest first (none until the source invoices it). */
  listOrderInvoices(sourceOrderId: string): Promise<OpenInvoice[]>;
  /** A posted invoice of this customer as the source prints it; null when it is not his (or not posted). */
  getInvoiceDocument(sourceCustomerId: string, sourceInvoiceId: string): Promise<PrintResponseDto | null>;
  placeOrder(order: OutboundOrder, idempotencyKey: string): Promise<{ sourceOrderId: string; number: string }>;
  getOrderStatus(sourceOrderId: string): Promise<SourceOrderStatus>;
  /** null when the signature does not verify. */
  verifyWebhook(headers: Record<string, string | string[] | undefined>, rawBody: Buffer): WebhookEvent | null;
}
