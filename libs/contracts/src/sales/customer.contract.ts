import { z } from 'zod';
import { updateOf } from '../common/update-schema';

export const customerTypeSchema = z.enum(['business', 'individual']);

export const customerSchema = z.object({
  id: z.guid(),
  name: z.string().min(1),
  code: z.string().min(1),
  customerType: customerTypeSchema,
  contactPerson: z.string().nullable(),
  email: z.string().email().nullable(),
  phone: z.string().nullable(),
  address: z.string().nullable(),
  taxNumber: z.string().nullable(),
  withholdingTaxRuleId: z.guid().nullable(),
  defaultCurrency: z.string().regex(/^[A-Z]{3}$/, 'defaultCurrency must be a three-letter ISO 4217 code'),
  paymentTermsDays: z.number().int().nonnegative().nullable(),
  notes: z.string().nullable(),
  isActive: z.boolean(),
  /** POS feature Stage 2 — read-only; never settable via createCustomerSchema/updateCustomerSchema. */
  isSystemDefault: z.boolean(),
  /** Default price list (null = the items' normal prices). */
  priceListId: z.guid().nullable(),
  /** Credit limit in minor units of defaultCurrency (null = unlimited). */
  creditLimitMinorUnits: z.string().regex(/^\d+$/).nullable(),
  /** Storefront minimum order in minor units of defaultCurrency (null = the shop default, migration 0172). */
  minimumOrderMinorUnits: z.string().regex(/^\d+$/).nullable().default(null),
  /** Default sales rep (migration 0110). */
  salesRepId: z.guid().nullable().default(null),
  /** Customer group (migration 0135) — its receivable account, if it has one. */
  customerGroupId: z.guid().nullable().default(null),
  customFields: z.record(z.string(), z.unknown()),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
  /** Paged list only (gap #59): the balance in the customer's currency (minor units, + = owes us) and the rep's name. */
  balanceMinorUnits: z.string().optional(),
  salesRepName: z.string().nullable().optional(),
});
export type CustomerDto = z.infer<typeof customerSchema>;

export const createCustomerSchema = z.object({
  name: z.string().min(1),
  /** Empty → the next automatic code (Settings › Numbering). */
  code: z.string().trim().optional(),
  customerType: customerTypeSchema.optional(),
  contactPerson: z.string().nullable().optional(),
  email: z.string().email().nullable().optional(),
  phone: z.string().nullable().optional(),
  address: z.string().nullable().optional(),
  taxNumber: z.string().nullable().optional(),
  withholdingTaxRuleId: z.guid().nullable().optional(),
  defaultCurrency: z.string().regex(/^[A-Z]{3}$/, 'defaultCurrency must be a three-letter ISO 4217 code'),
  paymentTermsDays: z.number().int().nonnegative().nullable().optional(),
  notes: z.string().nullable().optional(),
  isActive: z.boolean().optional(),
  priceListId: z.guid().nullable().optional(),
  salesRepId: z.guid().nullable().optional(),
  customerGroupId: z.guid().nullable().optional(),
  /** Minor units of defaultCurrency; null = unlimited. */
  creditLimitMinorUnits: z.string().regex(/^\d+$/).nullable().optional(),
  /** Minor units of defaultCurrency; null = the shop default. */
  minimumOrderMinorUnits: z.string().regex(/^\d+$/).nullable().optional(),
  customFields: z.record(z.string(), z.unknown()).optional(),
});
export type CreateCustomerDto = z.infer<typeof createCustomerSchema>;

export const updateCustomerSchema = updateOf(createCustomerSchema.partial());
export type UpdateCustomerDto = z.infer<typeof updateCustomerSchema>;

/** GET /customers/:id/credit-check — what the screen shows before confirming an order / posting an invoice. */
export const customerCreditCheckSchema = z.object({
  mode: z.enum(['off', 'warn', 'block']),
  currency: z.string(),
  /** null = no limit set. */
  limitMinorUnits: z.string().nullable(),
  balanceMinorUnits: z.string(),
  /** Confirmed orders not invoiced yet (W1). */
  pendingOrdersMinorUnits: z.string(),
  /** His cheques still in hand — the balance counts them as paid already (W1). */
  chequesInHandMinorUnits: z.string(),
  /** balance + pending orders + cheques in hand + the new document's amount. */
  exposureMinorUnits: z.string(),
  exceeded: z.boolean(),
  /** W1: invoices past their due date (+ the grace days) — 'off' when not checked. */
  overdueMode: z.enum(['off', 'warn', 'block']),
  overdueGraceDays: z.number().int(),
  overdueCount: z.number().int(),
  overdueMinorUnits: z.string(),
  oldestOverdueDays: z.number().int(),
  /** The user holds 'sales.override_credit_limit'. */
  canOverride: z.boolean(),
});

/** Body of POST /sales-orders/:id/confirm (optional): why the user goes past a credit block (W1). */
export const creditOverrideSchema = z.object({ creditOverrideReason: z.string().trim().max(500).optional() }).optional();
export type CreditOverrideDto = z.infer<typeof creditOverrideSchema>;
export type CustomerCreditCheckDto = z.infer<typeof customerCreditCheckSchema>;

// ── Excel import (gap #89) ──────────────────────────────────────────────
const importCell = z.string().max(500).nullable().optional();
export const customerImportRowSchema = z.object({
  rowNumber: z.number().int().min(1),
  code: importCell,
  name: importCell,
  customerType: importCell,
  contactPerson: importCell,
  phone: importCell,
  email: importCell,
  address: importCell,
  taxNumber: importCell,
  /** Customer group name. */
  group: importCell,
  /** Sales rep name or code. */
  salesRep: importCell,
  /** Price list name. */
  priceList: importCell,
  creditLimit: importCell,
  paymentTermsDays: importCell,
  /** + = the customer owes us, − = we owe him (on openingDate). */
  openingBalance: importCell,
  isActive: importCell,
  notes: importCell,
});
export type CustomerImportRowDto = z.infer<typeof customerImportRowSchema>;

export const customerImportRequestSchema = z.object({
  rows: z.array(customerImportRowSchema).min(1).max(5000),
  mode: z.enum(['create', 'upsert']).default('create'),
  dryRun: z.boolean().default(true),
  skipInvalid: z.boolean().default(false),
  /** Date of the opening balances in the file (required when any row has one). */
  openingDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
});
export type CustomerImportRequestDto = z.infer<typeof customerImportRequestSchema>;

export const customerImportRowResultSchema = z.object({
  rowNumber: z.number().int(),
  status: z.enum(['create', 'update', 'error']),
  code: z.string().nullable(),
  name: z.string().nullable(),
  errors: z.array(z.object({ field: z.string(), message: z.string() })),
  customerId: z.guid().nullable(),
});
export type CustomerImportRowResultDto = z.infer<typeof customerImportRowResultSchema>;

export const customerImportResultSchema = z.object({
  dryRun: z.boolean(),
  committed: z.boolean(),
  created: z.number().int(),
  updated: z.number().int(),
  failed: z.number().int(),
  rows: z.array(customerImportRowResultSchema),
});
export type CustomerImportResultDto = z.infer<typeof customerImportResultSchema>;
