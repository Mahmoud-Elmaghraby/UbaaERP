import { z } from 'zod';
import { sfCustomerStatusSchema, sfPhoneSchema } from './app.contract';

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
