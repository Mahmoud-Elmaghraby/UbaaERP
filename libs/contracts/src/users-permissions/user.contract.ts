import { z } from 'zod';

/**
 * Single source of truth for password complexity (CLAUDE.md §2.9 —
 * shared Zod contracts, backend + frontend). Previously both
 * createUserSchema.password and changePasswordSchema.newPassword only
 * checked length (min 8) — no complexity requirement at all. Kept
 * deliberately simple (length + the three standard character classes,
 * no special-character requirement, no dictionary/breach check) rather
 * than an aggressive policy that mostly just annoys real users; this is
 * a floor, not a full password-strength product.
 */
export const strongPassword = z
  .string()
  .min(8, 'Password must be at least 8 characters.')
  .max(128, 'Password must be at most 128 characters.')
  .refine((value) => /[a-z]/.test(value), 'Password must contain at least one lowercase letter.')
  .refine((value) => /[A-Z]/.test(value), 'Password must contain at least one uppercase letter.')
  .refine((value) => /[0-9]/.test(value), 'Password must contain at least one digit.');

export const userSchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  fullName: z.string().min(1),
  roleId: z.string().uuid(),
  isActive: z.boolean(),
  /** TOTP two-factor confirmed for this account. */
  twoFactorEnabled: z.boolean(),
  /** Last successful sign-in (from the audit log), null if never. */
  lastLoginAt: z.coerce.date().nullable(),
  /** Locked after too many wrong passwords, until this time (only on GET /users/:id). */
  lockedUntil: z.coerce.date().nullable().optional(),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
});
export type UserDto = z.infer<typeof userSchema>;

export const createUserSchema = z.object({
  email: z.string().email(),
  password: strongPassword,
  fullName: z.string().min(1),
  roleId: z.string().uuid(),
  isActive: z.boolean().optional(),
});
export type CreateUserDto = z.infer<typeof createUserSchema>;

export const updateUserSchema = z.object({
  fullName: z.string().min(1).optional(),
  roleId: z.string().uuid().optional(),
  isActive: z.boolean().optional(),
});
export type UpdateUserDto = z.infer<typeof updateUserSchema>;

/** An administrator sets a new password for someone else (no e-mail needed — the desktop build has none). */
export const setUserPasswordSchema = z.object({
  password: strongPassword,
});
export type SetUserPasswordDto = z.infer<typeof setUserPasswordSchema>;

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: strongPassword,
});
export type ChangePasswordDto = z.infer<typeof changePasswordSchema>;

export const setBranchAccessSchema = z.object({
  branchIds: z.array(z.string().uuid()),
});
export type SetBranchAccessDto = z.infer<typeof setBranchAccessSchema>;

/**
 * GET / PUT /users/:id/treasury-access (migration 0155, gaps #101 / #104): the treasuries the user may
 * receive money into / pay out of (empty → every treasury of their branches) and their own default box.
 */
export const userTreasuryAccessSchema = z
  .object({
    treasuries: z
      .array(z.object({ treasuryId: z.string().uuid(), canDeposit: z.boolean(), canWithdraw: z.boolean() }))
      .max(500)
      .refine((rows) => new Set(rows.map((r) => r.treasuryId)).size === rows.length, { message: 'duplicate treasury' }),
    defaultTreasuryId: z.string().uuid().nullable(),
  })
  .transform((v) => ({ ...v, treasuries: v.treasuries.filter((r) => r.canDeposit || r.canWithdraw) }));
export type UserTreasuryAccessDto = z.infer<typeof userTreasuryAccessSchema>;

export const setManagerSchema = z.object({
  managerId: z.string().uuid().nullable(),
});
export type SetManagerDto = z.infer<typeof setManagerSchema>;

/** A supervisor's POS approval PIN (4–6 digits), set by the user themself after typing their password. */
export const setPosPinSchema = z.object({
  pin: z.string().regex(/^\d{4,6}$/),
  currentPassword: z.string().min(1),
});
export type SetPosPinDto = z.infer<typeof setPosPinSchema>;

export const removePosPinSchema = z.object({ currentPassword: z.string().min(1) });
export type RemovePosPinDto = z.infer<typeof removePosPinSchema>;

export const posPinStatusSchema = z.object({
  /** The user may approve on a till (holds 'pos.supervise'). */
  canSupervise: z.boolean(),
  hasPin: z.boolean(),
});
export type PosPinStatusDto = z.infer<typeof posPinStatusSchema>;
