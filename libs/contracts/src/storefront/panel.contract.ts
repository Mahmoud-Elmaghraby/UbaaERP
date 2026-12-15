import { z } from 'zod';
import { moneySchema } from '../inventory/money.contract';
import { sfCustomerStatusSchema, sfOrderStatusSchema, sfPhoneSchema } from './app.contract';

/**
 * The storefront panel's API for the client's own staff (docs/product/storefront-phase1-plan.md §6), `/panel/v1/...`.
 * Staff accounts live in the client's storefront schema and get their own token audience: never a customer token,
 * never an ERP token.
 */

export const sfStaffLoginSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email()),
  password: z.string().min(1).max(128),
});
export type SfStaffLoginInput = z.infer<typeof sfStaffLoginSchema>;

export const sfStaffSessionSchema = z.object({
  accessToken: z.string(),
  accessExpiresAt: z.coerce.date(),
  staff: z.object({ id: z.guid(), name: z.string(), email: z.string() }),
});
export type SfStaffSessionDto = z.infer<typeof sfStaffSessionSchema>;

/** Staff link the account to a source (ERP) customer and the branch its orders go to. */
const sfLinkFields = {
  sourceCustomerId: z.string().trim().min(1).max(100),
  defaultBranchId: z.guid(),
};

export const sfInviteCustomerSchema = z.object({
  phone: sfPhoneSchema,
  name: z.string().trim().min(2).max(120),
  shopName: z.string().trim().min(2).max(160).nullable().default(null),
  ...sfLinkFields,
});
export type SfInviteCustomerInput = z.infer<typeof sfInviteCustomerSchema>;

/** The one-time code is returned once, for staff to hand over; only its hash is stored. */
export const sfInviteIssuedSchema = z.object({
  customerId: z.guid(),
  inviteCode: z.string(),
  expiresAt: z.coerce.date(),
});
export type SfInviteIssuedDto = z.infer<typeof sfInviteIssuedSchema>;

export const sfApproveCustomerSchema = z.object(sfLinkFields);
export type SfApproveCustomerInput = z.infer<typeof sfApproveCustomerSchema>;

export const sfRejectCustomerSchema = z.object({ reason: z.string().trim().min(1).max(500) });
export type SfRejectCustomerInput = z.infer<typeof sfRejectCustomerSchema>;

export const sfPanelCustomerSchema = z.object({
  id: z.guid(),
  phone: z.string(),
  name: z.string(),
  shopName: z.string().nullable(),
  origin: z.enum(['invite', 'signup']),
  status: sfCustomerStatusSchema,
  sourceCustomerId: z.string().nullable(),
  defaultBranchId: z.guid().nullable(),
  inviteExpiresAt: z.coerce.date().nullable(),
  createdAt: z.coerce.date(),
});
export type SfPanelCustomerDto = z.infer<typeof sfPanelCustomerSchema>;

// ---- Catalogue (panel) ----

/** Panel-owned presentation of an item; a sync never overwrites it. Omitted fields stay as they are. */
export const sfItemOverrideSchema = z
  .object({
    hidden: z.boolean(),
    featured: z.boolean(),
    sort: z.number().int().min(0).max(1_000_000).nullable(),
    description: z.string().trim().max(4000).nullable(),
    imageUrl: z.url().max(2000).nullable(),
  })
  .partial();
export type SfItemOverrideInput = z.infer<typeof sfItemOverrideSchema>;

export const sfSyncRunSchema = z.object({
  id: z.guid(),
  kind: z.enum(['catalog', 'prices', 'branches']),
  startedAt: z.coerce.date(),
  finishedAt: z.coerce.date().nullable(),
  counts: z.record(z.string(), z.number()).nullable(),
  error: z.string().nullable(),
});
export type SfSyncRunDto = z.infer<typeof sfSyncRunSchema>;

/** A source (ERP) customer, for staff choosing whom to invite or link. */
export const sfSourceCustomerSchema = z.object({
  sourceCustomerId: z.string(),
  name: z.string(),
  phone: z.string().nullable(),
  /** Already linked to an app account. */
  linked: z.boolean(),
});
export type SfSourceCustomerDto = z.infer<typeof sfSourceCustomerSchema>;

// ---- Orders (panel) ----

export const sfPushStateSchema = z.enum(['pending', 'sent', 'failed']);

export const sfPanelOrderSchema = z.object({
  id: z.guid(),
  number: z.string(),
  customerId: z.guid(),
  customerName: z.string(),
  status: sfOrderStatusSchema,
  pushState: sfPushStateSchema,
  pushAttempts: z.number().int(),
  lastPushError: z.string().nullable(),
  sourceOrderNumber: z.string().nullable(),
  total: moneySchema,
  createdAt: z.coerce.date(),
});
export type SfPanelOrderDto = z.infer<typeof sfPanelOrderSchema>;

// ---- Client settings: the connection to the ERP (plan §6) ----

/** Saved encrypted; the key and secret are never sent back. */
export const sfConnectorSettingsSchema = z.object({
  baseUrl: z.string().trim().url().max(300).refine((url) => /^https?:\/\//i.test(url), 'Must be an http(s) URL'),
  apiKey: z.string().trim().regex(/^ubk_[A-Za-z0-9_-]{20,}$/, 'Not an integration key'),
  webhookSecret: z.string().trim().min(24).max(200),
});
export type SfConnectorSettings = z.infer<typeof sfConnectorSettingsSchema>;

export const sfConnectorStatusSchema = z.object({
  connected: z.boolean(),
  baseUrl: z.string().nullable(),
  /** The key's first characters, to recognise it. */
  keyPrefix: z.string().nullable(),
  /** Set by "test connection": the ERP company and key name, or the error. */
  test: z
    .object({
      ok: z.boolean(),
      tenantName: z.string().nullable(),
      keyName: z.string().nullable(),
      error: z.string().nullable(),
      /** With error 'missing_scopes': what the key must also allow (gap #118). */
      missingScopes: z.array(z.string()).default([]),
    })
    .nullable(),
});
export type SfConnectorStatus = z.infer<typeof sfConnectorStatusSchema>;

/** An item as staff see it in the panel: the synced data and the panel's own override. */
export const sfPanelItemSchema = z.object({
  id: z.guid(),
  name: z.string(),
  categoryName: z.string().nullable(),
  /** From the source; inactive items are never shown in the app. */
  active: z.boolean(),
  sourceImageUrl: z.string().nullable(),
  sourceDescription: z.string().nullable(),
  hidden: z.boolean(),
  featured: z.boolean(),
  sort: z.number().int().nullable(),
  description: z.string().nullable(),
  imageUrl: z.string().nullable(),
});
export type SfPanelItemDto = z.infer<typeof sfPanelItemSchema>;

// ---- Shop profile (review batch 2, owner 2026-12-13) ----

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .transform((v) => (v ? v : null));

/** PUT /panel/v1/shop-profile: what the app shows under "contact the shop", and the privacy policy. */
export const sfShopProfileSchema = z.object({
  displayName: optionalText(120),
  phone: optionalText(40),
  whatsapp: sfPhoneSchema.nullable().or(z.literal('').transform(() => null)),
  address: optionalText(500),
  privacyPolicy: optionalText(20_000),
});
export type SfShopProfileInput = z.input<typeof sfShopProfileSchema>;
export type SfShopProfile = z.output<typeof sfShopProfileSchema>;

/** GET /panel/v1/shop-profile: the saved values, plus the ready-made policy text staff can start from. */
export const sfShopProfileViewSchema = z.object({
  profile: z.object({
    displayName: z.string().nullable(),
    phone: z.string().nullable(),
    whatsapp: z.string().nullable(),
    address: z.string().nullable(),
    privacyPolicy: z.string().nullable(),
  }),
  defaultPrivacyPolicy: z.string(),
  privacyUrl: z.string(),
});
export type SfShopProfileViewDto = z.infer<typeof sfShopProfileViewSchema>;

/** POST /panel/v1/customers/:id/reset-password: a one-time code for an active customer who forgot the password. */
export const sfResetIssuedSchema = z.object({ customerId: z.guid(), resetCode: z.string(), expiresAt: z.coerce.date() });
export type SfResetIssuedDto = z.infer<typeof sfResetIssuedSchema>;
