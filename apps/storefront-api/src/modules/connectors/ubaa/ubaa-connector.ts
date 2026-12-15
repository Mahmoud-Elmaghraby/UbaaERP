import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  INTEGRATION_DEFAULT_PRICE_LIST,
  INTEGRATION_IDEMPOTENCY_HEADER,
  INTEGRATION_SIGNATURE_HEADER,
  integrationBranchSchema,
  integrationCatalogPageSchema,
  integrationCustomerContextSchema,
  integrationCustomerSummarySchema,
  integrationOpenInvoiceSchema,
  integrationPricePageSchema,
  integrationSalesOrderSchema,
  integrationStatementSchema,
  integrationWebhookEnvelopeSchema,
  integrationWhoAmISchema,
  printResponseSchema,
  type PrintResponseDto,
  type IntegrationOpenInvoiceDto,
  type IntegrationSalesOrderDto,
  type IntegrationWhoAmIDto,
} from '@erp-platform/contracts';
import { Money } from '@erp-platform/shared-kernel';
import { z } from 'zod';
import {
  ConnectorError,
  DEFAULT_PRICE_LIST,
  type CatalogDelta,
  type CustomerContext,
  type CustomerStatement,
  type OpenInvoice,
  type OutboundOrder,
  type SourceBranch,
  type SourceCustomer,
  type SourceOrderStatus,
  type SourcePrice,
  type StatementKind,
  type StorefrontConnector,
  type WebhookEvent,
} from '../connector';

/** What a client's staff enter in the panel (stored encrypted in sf_tenants.connector_config). */
export interface UbaaConnectorConfig {
  /** The ERP API's base URL, e.g. https://api.ubaa.app */
  baseUrl: string;
  /** An integration key `ubk_…` made in the ERP's Settings → Integrations. */
  apiKey: string;
  /** The webhook signing secret shown once in the same screen. */
  webhookSecret: string;
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** A signed webhook older (or newer) than this is refused: a captured body cannot be replayed later. */
const SIGNATURE_TOLERANCE_SECONDS = 300;
const PAGE = 500;
const TIMEOUT_MS = 15_000;

/**
 * The Ubaa ERP behind a storefront (plan §3, step 11): its `/integration/v1` API over HTTP with the client's
 * integration key, and its HMAC-signed webhooks. Prices arrive resolved by the ERP's own rules; nothing is priced
 * here. Network failures, 429 and 5xx are retryable; other refusals are not (retrying the same call cannot help).
 */
export class UbaaConnector implements StorefrontConnector {
  private readonly base: string;

  constructor(
    private readonly config: UbaaConnectorConfig,
    private readonly fetchImpl: FetchLike = (url, init) => fetch(url, init),
    private readonly now: () => number = () => Date.now(),
  ) {
    this.base = `${config.baseUrl.replace(/\/+$/, '')}/integration/v1`;
  }

  /** The panel's "test connection". */
  whoAmI(): Promise<IntegrationWhoAmIDto> {
    return this.get('me', integrationWhoAmISchema);
  }

  async syncCatalog(since?: Date): Promise<CatalogDelta> {
    const delta: CatalogDelta = { categories: [], items: [] };
    let cursor: string | null = null;
    do {
      const params = new URLSearchParams({ limit: String(PAGE) });
      if (since) params.set('updatedSince', since.toISOString());
      if (cursor) params.set('cursor', cursor);
      const page = await this.get(`catalog?${params}`, integrationCatalogPageSchema);
      delta.categories.push(
        ...page.categories.map((c) => ({ sourceId: c.id, parentSourceId: c.parentId, name: c.name, active: c.active })),
      );
      delta.items.push(
        ...page.products.map((p) => ({
          sourceId: p.id,
          categorySourceId: p.categoryId,
          name: p.name,
          description: p.description,
          imageUrl: p.imageUrl,
          active: p.active,
          units: p.units.map((u) => ({ sourceUnitId: u.unitOfMeasureId, name: u.name, factor: u.factor, isDefault: u.isDefaultSaleUnit })),
          variants: p.variants.map((v) => ({
            sourceId: v.id,
            name: v.name,
            sku: v.sku,
            barcode: v.barcode,
            attributes: v.attributes,
            active: v.active,
          })),
          updatedAt: p.updatedAt,
        })),
      );
      cursor = page.nextCursor;
    } while (cursor);
    return delta;
  }

  async syncPrices(priceListRef: string): Promise<SourcePrice[]> {
    const id = priceListRef === DEFAULT_PRICE_LIST ? INTEGRATION_DEFAULT_PRICE_LIST : priceListRef;
    const prices: SourcePrice[] = [];
    let cursor: string | null = null;
    do {
      const params = new URLSearchParams({ limit: String(PAGE) });
      if (cursor) params.set('cursor', cursor);
      const page = await this.get(`price-lists/${encodeURIComponent(id)}/prices?${params}`, integrationPricePageSchema);
      prices.push(
        ...page.prices.map((p) => ({
          variantSourceId: p.productVariantId,
          sourceUnitId: p.unitOfMeasureId,
          price: Money.fromMinorUnits(BigInt(p.price.amountMinorUnits), p.price.currency),
        })),
      );
      cursor = page.nextCursor;
    } while (cursor);
    return prices;
  }

  async listBranches(): Promise<SourceBranch[]> {
    const branches = await this.get('branches', integrationBranchSchema.array());
    return branches.map((b) => ({ sourceId: b.id, name: b.name, active: b.active }));
  }

  async searchCustomers(query: string): Promise<SourceCustomer[]> {
    const found = await this.get(`customers?${new URLSearchParams({ q: query, limit: '20' })}`, integrationCustomerSummarySchema.array());
    return found.map((c) => ({ sourceCustomerId: c.id, name: c.name, phone: c.phone }));
  }

  async getCustomerContext(sourceCustomerId: string): Promise<CustomerContext | null> {
    try {
      const c = await this.get(`customers/${encodeURIComponent(sourceCustomerId)}/context`, integrationCustomerContextSchema);
      const money = (m: { amountMinorUnits: string; currency: string } | null) =>
        m ? Money.fromMinorUnits(BigInt(m.amountMinorUnits), m.currency) : null;
      return {
        sourceCustomerId: c.customerId,
        name: c.name,
        priceListRef: c.priceListId,
        creditLimit: money(c.creditLimit),
        balance: money(c.balance)!,
        minimumOrder: money(c.minimumOrder),
        credit: {
          mode: c.credit.mode,
          committed: money(c.credit.committed)!,
          overdueMode: c.credit.overdueMode,
          overdueCount: c.credit.overdueCount,
          overdueAmount: money(c.credit.overdueAmount)!,
        },
        active: c.active,
      };
    } catch (err) {
      if (err instanceof ConnectorError && (err.code === 'not_found' || err.code === 'invalid_input')) return null;
      throw err;
    }
  }

  async getStatement(sourceCustomerId: string, period: { from?: string; to?: string }): Promise<CustomerStatement> {
    const query = new URLSearchParams();
    if (period.from) query.set('from', period.from);
    if (period.to) query.set('to', period.to);
    const qs = query.size ? `?${query.toString()}` : '';
    const s = await this.get(`customers/${encodeURIComponent(sourceCustomerId)}/statement${qs}`, integrationStatementSchema);
    return {
      from: s.from ? day(s.from) : null,
      to: s.to ? day(s.to) : null,
      openingBalance: toMoney(s.openingBalance),
      rows: s.rows.map((r) => ({
        date: day(r.date),
        kind: STATEMENT_KINDS[r.kind] ?? 'other',
        number: r.number,
        dueDate: r.dueDate ? day(r.dueDate) : null,
        debit: toMoney(r.increase),
        credit: toMoney(r.decrease),
        balance: toMoney(r.balance),
      })),
      totalDebit: toMoney(s.totalIncrease),
      totalCredit: toMoney(s.totalDecrease),
      closingBalance: toMoney(s.closingBalance),
    };
  }

  async listOpenInvoices(sourceCustomerId: string): Promise<OpenInvoice[]> {
    const rows = await this.get(`customers/${encodeURIComponent(sourceCustomerId)}/open-invoices`, z.array(integrationOpenInvoiceSchema));
    return rows.map(toOpenInvoice);
  }

  async listOrderInvoices(sourceOrderId: string): Promise<OpenInvoice[]> {
    const rows = await this.get(`sales-orders/${encodeURIComponent(sourceOrderId)}/invoices`, z.array(integrationOpenInvoiceSchema));
    return rows.map(toOpenInvoice);
  }

  async getInvoiceDocument(sourceCustomerId: string, sourceInvoiceId: string): Promise<PrintResponseDto | null> {
    try {
      return await this.get(
        `customers/${encodeURIComponent(sourceCustomerId)}/invoices/${encodeURIComponent(sourceInvoiceId)}/print`,
        printResponseSchema,
      );
    } catch (err) {
      if (err instanceof ConnectorError && (err.code === 'not_found' || err.code === 'invalid_input')) return null;
      throw err;
    }
  }

  async placeOrder(order: OutboundOrder, idempotencyKey: string): Promise<{ sourceOrderId: string; number: string }> {
    const created = await this.request(
      'sales-orders',
      integrationSalesOrderSchema,
      {
        method: 'POST',
        headers: { [INTEGRATION_IDEMPOTENCY_HEADER]: idempotencyKey, 'content-type': 'application/json' },
        body: JSON.stringify({
          customerId: order.sourceCustomerId,
          branchId: order.branchSourceId,
          externalRef: order.number,
          notes: order.notes,
          lines: order.lines.map((l) => ({ productVariantId: l.variantSourceId, unitOfMeasureId: l.sourceUnitId, quantity: l.quantity, notes: l.note })),
        }),
      },
    );
    return { sourceOrderId: created.id, number: created.number };
  }

  async getOrderStatus(sourceOrderId: string): Promise<SourceOrderStatus> {
    return toStatus(await this.get(`sales-orders/${encodeURIComponent(sourceOrderId)}`, integrationSalesOrderSchema));
  }

  verifyWebhook(headers: Record<string, string | string[] | undefined>, rawBody: Buffer): WebhookEvent | null {
    const header = headers[INTEGRATION_SIGNATURE_HEADER.toLowerCase()];
    const match = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(Array.isArray(header) ? header[0] ?? '' : header ?? '');
    if (!match) return null;
    const timestamp = Number(match[1]);
    if (Math.abs(this.now() / 1000 - timestamp) > SIGNATURE_TOLERANCE_SECONDS) return null;
    const expected = createHmac('sha256', this.config.webhookSecret).update(`${timestamp}.`).update(rawBody).digest();
    const given = Buffer.from(match[2]!, 'hex');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    let json: unknown;
    try {
      json = JSON.parse(rawBody.toString('utf8'));
    } catch {
      return null;
    }
    const parsed = integrationWebhookEnvelopeSchema.safeParse(json);
    if (!parsed.success) return null;
    const envelope = parsed.data;
    return { eventId: envelope.eventId, type: envelope.type, occurredAt: envelope.occurredAt, order: toStatus(envelope.salesOrder), payload: json };
  }

  private get<S extends z.ZodTypeAny>(path: string, schema: S): Promise<z.infer<S>> {
    return this.request(path, schema, { method: 'GET' });
  }

  private async request<S extends z.ZodTypeAny>(path: string, schema: S, init: RequestInit): Promise<z.infer<S>> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.base}/${path}`, {
        ...init,
        headers: { ...(init.headers as Record<string, string> | undefined), authorization: `Bearer ${this.config.apiKey}`, accept: 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      throw new ConnectorError(`Ubaa unreachable: ${err instanceof Error ? err.message : String(err)}`, true, 'unreachable');
    }
    const text = await response.text();
    if (!response.ok) {
      const retryable = response.status === 429 || response.status >= 500;
      let code = `http_${response.status}`;
      try {
        const body = JSON.parse(text) as { code?: string };
        if (body.code) code = body.code;
      } catch {
        // not JSON: keep the status code
      }
      if (response.status === 404) code = 'not_found';
      else if (response.status === 400) code = 'invalid_input';
      else if (response.status === 401) code = 'invalid_key';
      throw new ConnectorError(`Ubaa refused ${init.method} ${path}: ${response.status} ${code}`, retryable, code);
    }
    const parsed = schema.safeParse(JSON.parse(text));
    if (!parsed.success) throw new ConnectorError(`Ubaa answered ${path} in an unexpected shape`, false, 'bad_response');
    return parsed.data;
  }
}

/** The ERP's ledger kinds the customer app names; the rest show as `other`. */
const STATEMENT_KINDS: Partial<Record<string, StatementKind>> = {
  opening_balance: 'opening_balance',
  sales_invoice: 'invoice',
  sales_credit_note: 'credit_note',
  financial_credit_note: 'credit_note',
  payment_received: 'payment',
  payment_received_void: 'payment_void',
  cheque_bounced: 'cheque_bounced',
  // Gap #119: these used to show as «حركة».
  cheque_represented: 'cheque_represented',
  customer_refund: 'refund',
  settlement_discount: 'settlement_discount',
  financial_credit_note_void: 'credit_note_void',
};

const toMoney = (m: { amountMinorUnits: string; currency: string }) => Money.fromMinorUnits(BigInt(m.amountMinorUnits), m.currency);
/** The calendar day of an ISO date or timestamp. */
const day = (iso: string) => iso.slice(0, 10);
const toOpenInvoice = (i: IntegrationOpenInvoiceDto): OpenInvoice => ({
  sourceInvoiceId: i.id,
  number: i.number,
  invoiceDate: i.invoiceDate ? day(i.invoiceDate) : null,
  dueDate: i.dueDate ? day(i.dueDate) : null,
  total: toMoney(i.total),
  outstanding: toMoney(i.outstanding),
  overdueDays: Math.max(0, i.overdueDays),
});

function toStatus(order: IntegrationSalesOrderDto): SourceOrderStatus {
  return { sourceOrderId: order.id, number: order.number, state: order.status, invoiced: order.invoiced };
}
