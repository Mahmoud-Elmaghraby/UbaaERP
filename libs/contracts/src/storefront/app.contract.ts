import { z } from 'zod';
import { moneySchema } from '../inventory/money.contract';
import { printResponseSchema } from '../printing/print.contract';

/**
 * The storefront's own API for the customer app (docs/product/storefront-phase1-plan.md §5), `/app/v1/...`.
 * A separate auth realm from the ERP: these tokens are never accepted by the ERP, nor the reverse.
 * Every name starts with `sf` so the root `export *` can't collide with an ERP contract.
 */

/** Egyptian mobile numbers, normalised to 01XXXXXXXXX by the server before storing or comparing. */
export const sfPhoneSchema = z
  .string()
  .trim()
  .transform((value) => value.replace(/[\s-]/g, '').replace(/^(\+20|0020)/, '0'))
  .pipe(z.string().regex(/^01[0125]\d{8}$/, 'invalid_phone'));

export const sfPasswordSchema = z.string().min(8).max(128);

export const sfCustomerStatusSchema = z.enum(['invited', 'pending_approval', 'active', 'rejected', 'disabled']);
export type SfCustomerStatus = z.infer<typeof sfCustomerStatusSchema>;

// ---- Auth ----

export const sfAcceptInviteSchema = z.object({
  phone: sfPhoneSchema,
  inviteCode: z.string().trim().min(6).max(16),
  password: sfPasswordSchema,
  deviceId: z.string().min(8).max(128),
});
export type SfAcceptInviteInput = z.infer<typeof sfAcceptInviteSchema>;

export const sfSignupSchema = z.object({
  name: z.string().trim().min(2).max(120),
  shopName: z.string().trim().min(2).max(160),
  phone: sfPhoneSchema,
  password: sfPasswordSchema,
});
export type SfSignupInput = z.infer<typeof sfSignupSchema>;

/** A sign-up gets no session: the account waits for staff to approve and link it (owner 2026-12-11). */
export const sfSignupResultSchema = z.object({ status: z.literal('pending_approval') });

export const sfLoginSchema = z.object({
  phone: sfPhoneSchema,
  password: z.string().min(1).max(128),
  deviceId: z.string().min(8).max(128),
});
export type SfLoginInput = z.infer<typeof sfLoginSchema>;

export const sfRefreshSchema = z.object({
  refreshToken: z.string().min(20),
  deviceId: z.string().min(8).max(128),
});
export type SfRefreshInput = z.infer<typeof sfRefreshSchema>;

export const sfSessionSchema = z.object({
  accessToken: z.string(),
  refreshToken: z.string(),
  accessExpiresAt: z.coerce.date(),
  customer: z.object({
    id: z.guid(),
    name: z.string(),
    shopName: z.string().nullable(),
    status: sfCustomerStatusSchema,
  }),
});
export type SfSessionDto = z.infer<typeof sfSessionSchema>;

// ---- Catalogue ----

export const sfUnitSchema = z.object({
  id: z.guid(),
  name: z.string(),
  factor: z.number().positive(),
  isDefault: z.boolean(),
  /** The customer's own price for this unit; null = not sold to this customer. */
  price: moneySchema.nullable(),
});

export const sfItemSchema = z.object({
  id: z.guid(),
  categoryId: z.guid().nullable(),
  variantId: z.guid(),
  name: z.string(),
  description: z.string().nullable(),
  imageUrl: z.string().nullable(),
  featured: z.boolean(),
  units: z.array(sfUnitSchema),
});
export type SfItemDto = z.infer<typeof sfItemSchema>;

export const sfCategorySchema = z.object({
  id: z.guid(),
  parentId: z.guid().nullable(),
  name: z.string(),
  sort: z.number().int(),
});

export const sfCatalogSchema = z.object({
  categories: z.array(sfCategorySchema),
  items: z.array(sfItemSchema),
  syncedAt: z.coerce.date().nullable(),
});
export type SfCatalogDto = z.infer<typeof sfCatalogSchema>;

/**
 * GET /app/v1/catalog/items: one page of the customer's catalogue, filtered and searched on the server (the app never
 * loads the whole catalogue). `q` matches every word in the name (Arabic-tolerant), or a barcode / SKU exactly.
 */
export const sfCatalogPageQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  categoryId: z.guid().optional(),
  favourites: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  /** Opaque: the `nextCursor` of the previous page. */
  cursor: z.string().regex(/^\d{1,6}$/).optional(),
  limit: z.coerce.number().int().min(1).max(60).default(30),
});
export type SfCatalogPageQuery = z.infer<typeof sfCatalogPageQuerySchema>;

export const sfCatalogPageSchema = z.object({
  items: z.array(sfItemSchema),
  /** null = this was the last page. */
  nextCursor: z.string().nullable(),
});
export type SfCatalogPageDto = z.infer<typeof sfCatalogPageSchema>;

/** GET /app/v1/catalog/categories: the active categories, and when the catalogue was last synced. */
export const sfCategoriesSchema = sfCatalogSchema.pick({ categories: true, syncedAt: true });
export type SfCategoriesDto = z.infer<typeof sfCategoriesSchema>;

// ---- Cart quote and orders ----

/** One sellable entry is an item variant; units belong to the item, prices to the variant + unit. */
export const sfCartLineSchema = z.object({
  itemId: z.guid(),
  variantId: z.guid(),
  unitId: z.guid(),
  quantity: z.number().int().positive().max(100_000),
  note: z.string().trim().max(500).nullable().default(null),
});

export const sfQuoteRequestSchema = z.object({
  lines: z.array(sfCartLineSchema).min(1).max(300),
});
export type SfQuoteRequest = z.infer<typeof sfQuoteRequestSchema>;

export const sfQuotedLineSchema = z.object({
  itemId: z.guid(),
  variantId: z.guid(),
  unitId: z.guid(),
  name: z.string(),
  unitName: z.string(),
  quantity: z.number().int().positive(),
  unitPrice: moneySchema,
  lineTotal: moneySchema,
  note: z.string().nullable(),
});

/**
 * Before submit, the same rules the ERP applies when staff confirm (credit limit and overdue invoices, per the shop's
 * settings) plus the storefront minimum order. `blocked` = the server will refuse this cart at submit.
 */
export const sfCheckoutChecksSchema = z.object({
  belowMinimum: z.boolean(),
  creditMode: z.enum(['off', 'warn', 'block']),
  creditLimit: moneySchema.nullable(),
  /** The limit minus what is owed or committed, before this cart; negative = already over; null = no limit. */
  availableCredit: moneySchema.nullable(),
  overLimit: z.boolean(),
  overdueMode: z.enum(['off', 'warn', 'block']),
  overdueCount: z.number().int().nonnegative(),
  overdueAmount: moneySchema,
  hasOverdue: z.boolean(),
  blocked: z.boolean(),
});
export type SfCheckoutChecksDto = z.infer<typeof sfCheckoutChecksSchema>;

export const sfQuoteSchema = z.object({
  lines: z.array(sfQuotedLineSchema),
  /** Cart lines dropped because the item is gone, hidden or has no price for this customer. */
  unavailable: z.array(
    z.object({ itemId: z.guid(), variantId: z.guid(), unitId: z.guid(), reason: z.enum(['not_found', 'no_price']) }),
  ),
  total: moneySchema.nullable(),
  /** The customer's own minimum, else the shop's; null = none (or the source could not be reached). */
  minimumOrder: moneySchema.nullable(),
  /** The shop's minimum-order and credit rules for this cart, read live; null = the source could not be reached. */
  checks: sfCheckoutChecksSchema.nullable(),
});
export type SfQuoteDto = z.infer<typeof sfQuoteSchema>;


export const sfPlaceOrderSchema = sfQuoteRequestSchema.extend({
  notes: z.string().trim().max(2000).nullable().default(null),
});
export type SfPlaceOrderInput = z.infer<typeof sfPlaceOrderSchema>;

/** Required on POST /orders: the same key returns the first order and creates nothing new. */
export const SF_IDEMPOTENCY_HEADER = 'Idempotency-Key';
export const sfIdempotencyKeySchema = z.string().trim().min(8).max(100);

/** 409 on checkout when the cart no longer prices as sent: the app shows this fresh quote instead. */
/** A 409 at submit that carries a fresh quote: re-priced (cart_changed) or refused by the shop's rules (checkout_blocked). */
export const sfCartChangedSchema = z.object({ code: z.enum(['cart_changed', 'checkout_blocked']), quote: sfQuoteSchema });

export const sfOrderStatusSchema = z.enum([
  'submitted',
  'received',
  'accepted',
  'partially_delivered',
  'delivered',
  'invoiced',
  'cancelled',
  'rejected',
]);
export type SfOrderStatus = z.infer<typeof sfOrderStatusSchema>;

export const sfOrderSummarySchema = z.object({
  id: z.guid(),
  number: z.string(),
  status: sfOrderStatusSchema,
  total: moneySchema,
  itemCount: z.number().int(),
  createdAt: z.coerce.date(),
});
export type SfOrderSummaryDto = z.infer<typeof sfOrderSummarySchema>;

export const sfOrderSchema = sfOrderSummarySchema.extend({
  notes: z.string().nullable(),
  /** The ERP's own order number once it reached the back office. */
  sourceOrderNumber: z.string().nullable(),
  lines: z.array(sfQuotedLineSchema),
  history: z.array(z.object({ status: sfOrderStatusSchema, at: z.coerce.date() })),
});
export type SfOrderDto = z.infer<typeof sfOrderSchema>;

/** GET /app/v1/orders?cursor=: newest first, a page at a time. */
export const sfOrdersPageQuerySchema = z.object({
  cursor: z.string().regex(/^\d{1,6}$/).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type SfOrdersPageQuery = z.infer<typeof sfOrdersPageQuerySchema>;
export const sfOrdersPageSchema = z.object({ orders: z.array(sfOrderSummarySchema), nextCursor: z.string().nullable() });
export type SfOrdersPageDto = z.infer<typeof sfOrdersPageSchema>;

// ---- Favourites and the suggested basket (tier A5) ----

/** The customer's favourite sellable entries (item variants), newest first; kept on the server across devices. */
export const sfFavouritesSchema = z.object({ variantIds: z.array(z.guid()) });
export type SfFavouritesDto = z.infer<typeof sfFavouritesSchema>;

/**
 * One line of "your usual order", worked out from the customer's own past orders: how much they usually take, how
 * often, and whether it is due again. Priced now, from the customer's own prices.
 */
export const sfSuggestedLineSchema = sfQuotedLineSchema.extend({
  /** In how many of the orders looked at this line appears. */
  timesOrdered: z.number().int().positive(),
  lastOrderedAt: z.coerce.date(),
  /** The usual number of days between two orders of it; null = not enough history to tell. */
  everyDays: z.number().int().positive().nullable(),
  /** The usual gap has passed (or nearly): the customer probably needs it now. */
  due: z.boolean(),
});
export type SfSuggestedLineDto = z.infer<typeof sfSuggestedLineSchema>;

export const sfSuggestedBasketSchema = z.object({
  /** How many past orders the suggestion is built from (0 = no history yet). */
  basedOnOrders: z.number().int().nonnegative(),
  lines: z.array(sfSuggestedLineSchema),
});
export type SfSuggestedBasketDto = z.infer<typeof sfSuggestedBasketSchema>;

// ---- Order-status notifications (tier A3) ----

/** ExponentPushToken[...] or the newer ExpoPushToken[...]: the only kind the storefront sends to (Expo Push). */
export const SF_EXPO_PUSH_TOKEN_PATTERN = /^Expo(nent)?PushToken\[[A-Za-z0-9_-]{10,200}\]$/;

/** PUT /app/v1/me/push-token: this phone's token, on the session it signed in with; null = stop notifications. */
export const sfPushTokenSchema = z.object({ token: z.string().regex(SF_EXPO_PUSH_TOKEN_PATTERN).nullable() });
export type SfPushTokenInput = z.infer<typeof sfPushTokenSchema>;

/** `data` of an order-status notification: the app opens the order when it is tapped. */
export const sfOrderNotificationDataSchema = z.object({ type: z.literal('order_status'), orderId: z.guid(), status: z.string() });

// ---- Account (B2B) ----

export const sfAccountContextSchema = z.object({
  creditLimit: moneySchema.nullable(),
  balance: moneySchema,
  /**
   * The limit minus the balance, confirmed orders not invoiced, cheques in hand and app orders still under review —
   * the same figure the cart checks against; negative = over the limit; null = no limit.
   */
  availableCredit: moneySchema.nullable(),
  minimumOrder: moneySchema.nullable(),
});
export type SfAccountContextDto = z.infer<typeof sfAccountContextSchema>;

/** A real calendar day, YYYY-MM-DD. */
const isoDate = z.iso.date();

/** A period of the customer's own statement; both ends optional (the source's defaults apply). */
export const sfStatementQuerySchema = z
  .object({ from: isoDate.optional(), to: isoDate.optional() })
  .refine((q) => !q.from || !q.to || q.from <= q.to, { message: 'from must not be after to', path: ['from'] });
export type SfStatementQuery = z.infer<typeof sfStatementQuerySchema>;

/** What moved the balance. Kinds the app has no label for fall back to `other` (the source may add kinds). */
export const sfStatementKindSchema = z.enum([
  'opening_balance',
  'invoice',
  'credit_note',
  'credit_note_void',
  'payment',
  'payment_void',
  'cheque_bounced',
  'cheque_represented',
  'refund',
  'settlement_discount',
  'other',
]);
export type SfStatementKind = z.infer<typeof sfStatementKindSchema>;

export const sfStatementRowSchema = z.object({
  date: isoDate,
  kind: sfStatementKindSchema,
  number: z.string(),
  dueDate: isoDate.nullable(),
  /** Raises what the customer owes (an invoice). */
  debit: moneySchema,
  /** Lowers it (a payment, a credit note). */
  credit: moneySchema,
  balance: moneySchema,
});
export type SfStatementRowDto = z.infer<typeof sfStatementRowSchema>;

export const sfStatementSchema = z.object({
  from: isoDate.nullable(),
  to: isoDate.nullable(),
  openingBalance: moneySchema,
  rows: z.array(sfStatementRowSchema),
  totalDebit: moneySchema,
  totalCredit: moneySchema,
  closingBalance: moneySchema,
});
export type SfStatementDto = z.infer<typeof sfStatementSchema>;

/** An invoice the customer still owes on. */
export const sfOpenInvoiceSchema = z.object({
  /** The source's invoice id: opens the invoice (app/v1/invoices/:id). */
  id: z.string().min(1).max(100),
  number: z.string(),
  invoiceDate: isoDate.nullable(),
  dueDate: isoDate.nullable(),
  total: moneySchema,
  outstanding: moneySchema,
  /** Days past due; 0 = not due yet. */
  overdueDays: z.number().int().nonnegative(),
});
export type SfOpenInvoiceDto = z.infer<typeof sfOpenInvoiceSchema>;

/** One posted invoice of the customer, exactly as the source prints it, with the shop's template (tier A4). */
export const sfInvoiceDocumentSchema = printResponseSchema;
export type SfInvoiceDocumentDto = z.infer<typeof sfInvoiceDocumentSchema>;

// ---- The customer's own account basics (review batch 2, owner 2026-12-13) ----

/** GET and PUT /app/v1/me: the signed-in customer. The phone is the sign-in name, so only staff can change it. */
export const sfMeSchema = z.object({
  id: z.guid(),
  phone: z.string(),
  name: z.string(),
  shopName: z.string().nullable(),
  status: z.string(),
});
export type SfMeDto = z.infer<typeof sfMeSchema>;

export const sfUpdateProfileSchema = z.object({
  name: z.string().trim().min(2).max(120),
  shopName: z.string().trim().min(2).max(160),
});
export type SfUpdateProfileInput = z.infer<typeof sfUpdateProfileSchema>;

/** POST /app/v1/me/password: every other phone signed in to the account is signed out. */
export const sfChangePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: sfPasswordSchema,
});
export type SfChangePasswordInput = z.infer<typeof sfChangePasswordSchema>;

/**
 * POST /app/v1/me/delete: the password again, so a phone left unlocked can't delete the account. Wipes the sign-in data
 * and undoes the link to the shop's customer; the shop's own records (the customer, invoices, orders) stay.
 */
export const sfDeleteAccountSchema = z.object({ password: z.string().min(1).max(128) });
export type SfDeleteAccountInput = z.infer<typeof sfDeleteAccountSchema>;

/** POST /app/v1/auth/reset-password: the one-time code the shop's staff issued from the panel (no SMS). */
export const sfResetPasswordSchema = z.object({
  phone: sfPhoneSchema,
  resetCode: z.string().trim().min(6).max(16),
  password: sfPasswordSchema,
  deviceId: z.string().min(8).max(128),
});
export type SfResetPasswordInput = z.infer<typeof sfResetPasswordSchema>;

/** GET /app/v1/shop (no sign-in needed): how to reach the shop, and its privacy policy (never empty). */
export const sfShopInfoSchema = z.object({
  name: z.string(),
  phone: z.string().nullable(),
  whatsapp: z.string().nullable(),
  address: z.string().nullable(),
  privacyPolicy: z.string(),
  /** The public web page of the same policy, for the app-store listings. */
  privacyUrl: z.string(),
});
export type SfShopInfoDto = z.infer<typeof sfShopInfoSchema>;
