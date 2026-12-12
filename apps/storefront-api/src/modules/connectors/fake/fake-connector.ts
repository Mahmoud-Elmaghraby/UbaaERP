import { randomUUID } from 'node:crypto';
import type { PrintResponseDto } from '@erp-platform/contracts';
import { Money } from '@erp-platform/shared-kernel';
import type {
  CatalogDelta,
  CustomerContext,
  CustomerStatement,
  OpenInvoice,
  OutboundOrder,
  SourceBranch,
  SourceCategory,
  SourceCustomer,
  SourceItem,
  SourceOrderStatus,
  SourcePrice,
  StorefrontConnector,
  WebhookEvent,
} from '../connector';
import { ConnectorError } from '../connector';

/**
 * An in-memory source for unit and e2e tests (plan §3). Tests set its state directly; it records what the storefront
 * sent so assertions can check it. `failNext` makes the next calls throw, to exercise retries.
 */
export class FakeConnector implements StorefrontConnector {
  categories: SourceCategory[] = [];
  items: SourceItem[] = [];
  prices = new Map<string, SourcePrice[]>();
  branches: SourceBranch[] = [];
  customers = new Map<string, CustomerContext & { phone: string | null }>();
  /** Per source customer id; a customer without one gets an empty statement. */
  statements = new Map<string, CustomerStatement>();
  openInvoices = new Map<string, OpenInvoice[]>();
  /** Per source order id. */
  orderInvoices = new Map<string, OpenInvoice[]>();
  /** Per source invoice id, with the customer it belongs to. */
  invoiceDocuments = new Map<string, { sourceCustomerId: string; printed: PrintResponseDto }>();
  orders = new Map<string, { order: OutboundOrder; idempotencyKey: string; status: SourceOrderStatus }>();
  readonly calls: string[] = [];
  private failures: ConnectorError[] = [];
  /** Shared secret for verifyWebhook: the fake accepts a body whose `x-fake-signature` header equals it. */
  webhookSecret = 'fake-webhook-secret';

  failNext(times: number, retryable = true): void {
    for (let i = 0; i < times; i++) this.failures.push(new ConnectorError('fake failure', retryable));
  }

  private call(name: string): void {
    this.calls.push(name);
    const failure = this.failures.shift();
    if (failure) throw failure;
  }

  async syncCatalog(since?: Date): Promise<CatalogDelta> {
    this.call('syncCatalog');
    const items = since ? this.items.filter((i) => i.updatedAt.getTime() >= since.getTime()) : this.items;
    return { categories: this.categories, items };
  }

  async syncPrices(priceListRef: string): Promise<SourcePrice[]> {
    this.call(`syncPrices:${priceListRef}`);
    return this.prices.get(priceListRef) ?? [];
  }

  async listBranches(): Promise<SourceBranch[]> {
    this.call('listBranches');
    return this.branches;
  }

  async searchCustomers(query: string): Promise<SourceCustomer[]> {
    this.call('searchCustomers');
    const q = query.trim().toLowerCase();
    return [...this.customers.values()]
      .filter((c) => c.name.toLowerCase().includes(q) || (c.phone ?? '').includes(q))
      .map((c) => ({ sourceCustomerId: c.sourceCustomerId, name: c.name, phone: c.phone }));
  }

  async getCustomerContext(sourceCustomerId: string): Promise<CustomerContext | null> {
    this.call('getCustomerContext');
    const c = this.customers.get(sourceCustomerId);
    if (!c) return null;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { phone, ...context } = c;
    return context;
  }

  async getStatement(sourceCustomerId: string, period: { from?: string; to?: string }): Promise<CustomerStatement> {
    this.call(`getStatement:${period.from ?? ''}..${period.to ?? ''}`);
    const found = this.statements.get(sourceCustomerId);
    if (found) return found;
    const zero = Money.zero('EGP');
    return { from: period.from ?? null, to: period.to ?? null, openingBalance: zero, rows: [], totalDebit: zero, totalCredit: zero, closingBalance: zero };
  }

  async listOpenInvoices(sourceCustomerId: string): Promise<OpenInvoice[]> {
    this.call('listOpenInvoices');
    return this.openInvoices.get(sourceCustomerId) ?? [];
  }

  async listOrderInvoices(sourceOrderId: string): Promise<OpenInvoice[]> {
    this.call('listOrderInvoices');
    return this.orderInvoices.get(sourceOrderId) ?? [];
  }

  async getInvoiceDocument(sourceCustomerId: string, sourceInvoiceId: string): Promise<PrintResponseDto | null> {
    this.call('getInvoiceDocument');
    const doc = this.invoiceDocuments.get(sourceInvoiceId);
    return doc && doc.sourceCustomerId === sourceCustomerId ? doc.printed : null;
  }

  async placeOrder(order: OutboundOrder, idempotencyKey: string): Promise<{ sourceOrderId: string; number: string }> {
    this.call('placeOrder');
    const existing = [...this.orders.values()].find((o) => o.idempotencyKey === idempotencyKey);
    if (existing) return { sourceOrderId: existing.status.sourceOrderId, number: existing.status.number };
    const sourceOrderId = randomUUID();
    const number = `SO-${this.orders.size + 1}`;
    this.orders.set(sourceOrderId, { order, idempotencyKey, status: { sourceOrderId, number, state: 'draft', invoiced: false } });
    return { sourceOrderId, number };
  }

  async getOrderStatus(sourceOrderId: string): Promise<SourceOrderStatus> {
    this.call('getOrderStatus');
    const o = this.orders.get(sourceOrderId);
    if (!o) throw new ConnectorError('order not found', false, 'not_found');
    return o.status;
  }

  verifyWebhook(headers: Record<string, string | string[] | undefined>, rawBody: Buffer): WebhookEvent | null {
    if (headers['x-fake-signature'] !== this.webhookSecret) return null;
    const body = JSON.parse(rawBody.toString('utf8')) as { eventId: string; type: string; occurredAt: string; order: SourceOrderStatus };
    return { eventId: body.eventId, type: body.type, occurredAt: new Date(body.occurredAt), order: body.order, payload: body };
  }
}
