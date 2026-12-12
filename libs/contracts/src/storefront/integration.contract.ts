import { z } from 'zod';
import { moneySchema } from '../inventory/money.contract';
import { partyStatementQuerySchema, partyStatementSchema } from '../statements/party-statement.contract';

/**
 * The ERP's integration API v1 (docs/product/storefront-phase1-plan.md §4): what the storefront's Ubaa connector
 * reads and writes over HTTP with a tenant's integration API key. Never used by the ERP's own web app.
 * Every name starts with `integration` so the root `export *` can't collide with an ERP contract.
 */

export const INTEGRATION_API_VERSION = 'v1';
export const INTEGRATION_IDEMPOTENCY_HEADER = 'Idempotency-Key';
export const INTEGRATION_SIGNATURE_HEADER = 'X-Ubaa-Signature';

export const integrationScopeSchema = z.enum([
  'catalog:read',
  'customers:read',
  'orders:write',
  'orders:read',
  'statements:read',
]);
export type IntegrationScope = z.infer<typeof integrationScopeSchema>;

/** Delta reads: everything changed at or after `updatedSince`, paged by an opaque cursor. */
export const integrationDeltaQuerySchema = z.object({
  updatedSince: z.coerce.date().optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});
export type IntegrationDeltaQuery = z.infer<typeof integrationDeltaQuerySchema>;

export const integrationCategorySchema = z.object({
  id: z.guid(),
  parentId: z.guid().nullable(),
  name: z.string(),
  active: z.boolean(),
  updatedAt: z.coerce.date(),
});

export const integrationUnitSchema = z.object({
  /** null = the product's base unit. */
  unitOfMeasureId: z.guid().nullable(),
  name: z.string(),
  /** How many base units this unit holds (a carton of 24 = 24). */
  factor: z.number().positive(),
  isDefaultSaleUnit: z.boolean(),
});

export const integrationVariantSchema = z.object({
  id: z.guid(),
  name: z.string(),
  sku: z.string().nullable(),
  barcode: z.string().nullable(),
  attributes: z.record(z.string(), z.string()),
  active: z.boolean(),
});

export const integrationProductSchema = z.object({
  id: z.guid(),
  categoryId: z.guid().nullable(),
  name: z.string(),
  description: z.string().nullable(),
  imageUrl: z.string().nullable(),
  active: z.boolean(),
  /** The product's own default sale price, used when a customer's price list has no row for it. */
  defaultPrice: moneySchema.nullable(),
  units: z.array(integrationUnitSchema),
  variants: z.array(integrationVariantSchema),
  updatedAt: z.coerce.date(),
});
export type IntegrationProductDto = z.infer<typeof integrationProductSchema>;

export const integrationCatalogPageSchema = z.object({
  categories: z.array(integrationCategorySchema),
  products: z.array(integrationProductSchema),
  nextCursor: z.string().nullable(),
});
export type IntegrationCatalogPageDto = z.infer<typeof integrationCatalogPageSchema>;

export const integrationPriceSchema = z.object({
  productVariantId: z.guid(),
  unitOfMeasureId: z.guid().nullable(),
  price: moneySchema,
});

/** `price-lists/default/prices` = the tenant's normal prices (no list). */
export const INTEGRATION_DEFAULT_PRICE_LIST = 'default';

/**
 * Every variant × unit of one list, priced by the ERP's own rules (shared-kernel buildPricer) at the base quantity,
 * so quantity breaks above it are not in the feed. Always the full list (paged): a price depends on the list, its
 * category rules and the item and unit prices, so there is no cheap delta.
 */
export const integrationPricePageSchema = z.object({
  /** null = the tenant's normal prices. */
  priceListId: z.guid().nullable(),
  currency: z.string(),
  prices: z.array(integrationPriceSchema),
  nextCursor: z.string().nullable(),
});
export type IntegrationPricePageDto = z.infer<typeof integrationPricePageSchema>;

export const integrationBranchSchema = z.object({
  id: z.guid(),
  name: z.string(),
  active: z.boolean(),
});
export type IntegrationBranchDto = z.infer<typeof integrationBranchSchema>;

/** A minimal customer row, for staff picking whom to invite or link. */
export const integrationCustomerSummarySchema = z.object({
  id: z.guid(),
  name: z.string(),
  phone: z.string().nullable(),
  branchId: z.guid().nullable(),
});
export type IntegrationCustomerSummaryDto = z.infer<typeof integrationCustomerSummarySchema>;

export const integrationCustomerSearchQuerySchema = z.object({
  /** Name, code or phone (part of it). */
  q: z.string().trim().min(1).max(100),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type IntegrationCustomerSearchQuery = z.infer<typeof integrationCustomerSearchQuerySchema>;

export const creditRuleModeSchema = z.enum(['off', 'warn', 'block']);
export type CreditRuleMode = z.infer<typeof creditRuleModeSchema>;

export const integrationCustomerContextSchema = z.object({
  customerId: z.guid(),
  name: z.string(),
  /** null = the tenant's default prices. */
  priceListId: z.guid().nullable(),
  creditLimit: moneySchema.nullable(),
  /** What the customer owes now (positive = owes). */
  balance: moneySchema,
  /** Smallest storefront order: the customer's own (migration 0172), else the shop default; null = none. */
  minimumOrder: moneySchema.nullable(),
  /**
   * The shop's credit rules ('sales.creditLimitMode' / 'sales.overdueInvoiceMode') and what already counts against the
   * limit besides the balance, so the storefront applies the same rule the ERP applies when staff confirm.
   */
  credit: z.object({
    mode: creditRuleModeSchema,
    /** Confirmed orders not invoiced yet + his cheques still in hand (0 when the check is off). */
    committed: moneySchema,
    overdueMode: creditRuleModeSchema,
    overdueCount: z.number().int().nonnegative(),
    overdueAmount: moneySchema,
  }),
  active: z.boolean(),
});
export type IntegrationCustomerContextDto = z.infer<typeof integrationCustomerContextSchema>;

/** A customer's statement: the ERP's own party statement, in the customer's currency unless asked. */
export const integrationStatementQuerySchema = partyStatementQuerySchema;
export type IntegrationStatementQuery = z.infer<typeof integrationStatementQuerySchema>;
export const integrationStatementSchema = partyStatementSchema;
export type IntegrationStatementDto = z.infer<typeof integrationStatementSchema>;

/** A posted invoice the customer still owes on. */
export const integrationOpenInvoiceSchema = z.object({
  id: z.guid(),
  number: z.string(),
  invoiceDate: z.string().nullable(),
  dueDate: z.string().nullable(),
  total: moneySchema,
  outstanding: moneySchema,
  /** Days past due (0 = not due yet). */
  overdueDays: z.number().int(),
});
export type IntegrationOpenInvoiceDto = z.infer<typeof integrationOpenInvoiceSchema>;

export const integrationCreateSalesOrderSchema = z.object({
  customerId: z.guid(),
  branchId: z.guid(),
  /** The storefront's order number, shown to staff and kept as the order's external reference. */
  externalRef: z.string().min(1).max(64),
  notes: z.string().max(2000).nullable().default(null),
  lines: z
    .array(
      z.object({
        productVariantId: z.guid(),
        unitOfMeasureId: z.guid().nullable(),
        quantity: z.number().positive(),
        notes: z.string().max(500).nullable().default(null),
      }),
    )
    .min(1)
    .max(500),
});
export type IntegrationCreateSalesOrderInput = z.infer<typeof integrationCreateSalesOrderSchema>;

export const integrationOrderStateSchema = z.enum([
  'draft',
  'confirmed',
  'partially_delivered',
  'fully_delivered',
  'cancelled',
]);

export const integrationSalesOrderSchema = z.object({
  id: z.guid(),
  number: z.string(),
  externalRef: z.string().nullable(),
  status: integrationOrderStateSchema,
  invoiced: z.boolean(),
  total: moneySchema,
  updatedAt: z.coerce.date(),
});
export type IntegrationSalesOrderDto = z.infer<typeof integrationSalesOrderSchema>;

export const integrationWebhookEventTypeSchema = z.enum([
  'sales.sales_order.confirmed',
  'sales.sales_order.cancelled',
  'sales.delivery.confirmed',
  'sales.sales_invoice.posted',
]);
export type IntegrationWebhookEventType = z.infer<typeof integrationWebhookEventTypeSchema>;

/** The body the ERP posts to a webhook subscription, signed with HMAC-SHA256 in INTEGRATION_SIGNATURE_HEADER. */
export const integrationWebhookEnvelopeSchema = z.object({
  /** The outbox event id: unique, the receiver deduplicates on it. */
  eventId: z.guid(),
  type: integrationWebhookEventTypeSchema,
  occurredAt: z.coerce.date(),
  salesOrder: integrationSalesOrderSchema,
});
export type IntegrationWebhookEnvelope = z.infer<typeof integrationWebhookEnvelopeSchema>;

// ---- Key management (ERP web, Settings → Integrations; JWT + settings.integrations.manage) ----

export const integrationCreateKeySchema = z.object({
  name: z.string().trim().min(2).max(100),
  scopes: z.array(integrationScopeSchema).min(1).max(5),
});
export type IntegrationCreateKeyInput = z.infer<typeof integrationCreateKeySchema>;

export const integrationKeySchema = z.object({
  id: z.guid(),
  name: z.string(),
  /** The first characters of the key, to recognise it in the list. */
  keyPrefix: z.string(),
  scopes: z.array(integrationScopeSchema),
  createdAt: z.coerce.date(),
  lastUsedAt: z.coerce.date().nullable(),
  revokedAt: z.coerce.date().nullable(),
});
export type IntegrationKeyDto = z.infer<typeof integrationKeySchema>;

/** Returned once, at creation: the full key is never shown again. */
export const integrationKeyCreatedSchema = integrationKeySchema.extend({ key: z.string() });
export type IntegrationKeyCreatedDto = z.infer<typeof integrationKeyCreatedSchema>;

// ---- Webhooks (ERP web, Settings → Integrations; JWT + settings.integrations.manage) ----

const webhookUrlSchema = z.string().trim().url().max(500).refine((url) => /^https?:\/\//i.test(url), 'Must be an http(s) URL');

export const integrationWebhookSubscriptionSchema = z.object({
  id: z.guid(),
  url: z.string(),
  /** Empty = every event type. */
  eventTypes: z.array(integrationWebhookEventTypeSchema),
  isActive: z.boolean(),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
});
export type IntegrationWebhookSubscriptionDto = z.infer<typeof integrationWebhookSubscriptionSchema>;

/** Create: `secret` omitted = the ERP generates one and returns it once. Update: omitted = unchanged. */
export const integrationSaveWebhookSchema = z.object({
  url: webhookUrlSchema,
  secret: z.string().min(24).max(200).optional(),
  eventTypes: z.array(integrationWebhookEventTypeSchema).max(4).default([]),
  isActive: z.boolean().default(true),
});
export type IntegrationSaveWebhookInput = z.infer<typeof integrationSaveWebhookSchema>;

/** Returned at creation (and when the secret is replaced): the signing secret is never shown again. */
export const integrationWebhookCreatedSchema = integrationWebhookSubscriptionSchema.extend({ secret: z.string().nullable() });
export type IntegrationWebhookCreatedDto = z.infer<typeof integrationWebhookCreatedSchema>;

export const integrationWebhookDeliveryStatusSchema = z.enum(['pending', 'delivered', 'failed']);

export const integrationWebhookDeliverySchema = z.object({
  id: z.guid(),
  subscriptionId: z.guid(),
  eventType: z.string(),
  /** The order number the event is about, when it has one. */
  orderNumber: z.string().nullable(),
  status: integrationWebhookDeliveryStatusSchema,
  attempts: z.number().int(),
  lastStatusCode: z.number().int().nullable(),
  lastError: z.string().nullable(),
  nextAttemptAt: z.coerce.date(),
  deliveredAt: z.coerce.date().nullable(),
  createdAt: z.coerce.date(),
});
export type IntegrationWebhookDeliveryDto = z.infer<typeof integrationWebhookDeliverySchema>;

/** GET /integration/v1/me — the storefront's "test connection". */
export const integrationWhoAmISchema = z.object({
  tenantName: z.string(),
  keyName: z.string(),
  scopes: z.array(integrationScopeSchema),
});
export type IntegrationWhoAmIDto = z.infer<typeof integrationWhoAmISchema>;
