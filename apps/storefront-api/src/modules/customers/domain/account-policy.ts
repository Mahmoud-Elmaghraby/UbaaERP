/**
 * Rules for the storefront's customer and staff accounts (plan §5, owner 2026-12-11). Pure functions: no clock, no
 * database — callers pass `now`.
 */
import type { SfCustomerStatus } from '@erp-platform/contracts';

export const MAX_FAILED_LOGINS = 5;
export const LOCKOUT_MINUTES = 15;
export const INVITE_VALID_DAYS = 7;

export interface LoginAttemptState {
  failedLogins: number;
  lockedUntil: Date | null;
}

export function isLocked(state: LoginAttemptState, now: Date): boolean {
  return state.lockedUntil !== null && state.lockedUntil.getTime() > now.getTime();
}

/** After a wrong password or invite code: the 5th failure in a row locks the account for 15 minutes. */
export function afterFailedAttempt(state: LoginAttemptState, now: Date): LoginAttemptState {
  // A lock that already ran out starts a fresh count.
  const failed = (state.lockedUntil && !isLocked(state, now) ? 0 : state.failedLogins) + 1;
  if (failed >= MAX_FAILED_LOGINS) {
    return { failedLogins: 0, lockedUntil: new Date(now.getTime() + LOCKOUT_MINUTES * 60_000) };
  }
  return { failedLogins: failed, lockedUntil: null };
}

export const inviteExpiry = (now: Date): Date => new Date(now.getTime() + INVITE_VALID_DAYS * 86_400_000);

/** A forgotten-password code is handed over by phone or WhatsApp the same day: it works for 24 hours, once. */
export const RESET_VALID_HOURS = 24;
export const resetExpiry = (now: Date): Date => new Date(now.getTime() + RESET_VALID_HOURS * 3_600_000);

/**
 * What deleting an account leaves of its row (owner 2026-12-13): nothing that identifies the person or signs in.
 * The phone becomes a placeholder so the number is free to sign up again, and the link to the source customer is
 * undone so staff can link that customer to a new account; the source's customer and invoices are not touched.
 */
export function wipedAccount(id: string, now: Date) {
  return {
    status: 'deleted' as const,
    phone: `deleted:${id}`,
    name: '',
    shop_name: null,
    source_customer_id: null,
    price_list_ref: null,
    default_branch_id: null,
    password_hash: null,
    invite_code_hash: null,
    invite_expires_at: null,
    reset_code_hash: null,
    reset_expires_at: null,
    rejected_reason: null,
    failed_logins: 0,
    locked_until: null,
    deleted_at: now,
  };
}

/**
 * Why a customer with the right password still may not sign in. Only an active account — linked by staff to a source
 * customer and a branch — gets a session; a sign-up waits for approval and sees nothing else.
 */
export function signInRefusal(status: SfCustomerStatus | 'deleted'): 'pending_approval' | 'rejected' | 'disabled' | 'invite_not_accepted' | null {
  switch (status) {
    case 'active':
      return null;
    case 'invited':
      return 'invite_not_accepted';
    case 'deleted':
      // Unreachable by phone (the number was freed), but never a way in.
      return 'disabled';
    default:
      return status;
  }
}

/** Staff actions and the statuses they may start from. A deleted account accepts none. */
const TRANSITIONS = {
  approve: ['pending_approval'],
  reject: ['pending_approval'],
  disable: ['invited', 'pending_approval', 'active'],
  enable: ['disabled'],
  reinvite: ['invited'],
  resetPassword: ['active'],
} as const satisfies Record<string, readonly SfCustomerStatus[]>;
export type StaffAction = keyof typeof TRANSITIONS;

export function canApply(action: StaffAction, from: SfCustomerStatus | 'deleted'): boolean {
  return from !== 'deleted' && (TRANSITIONS[action] as readonly SfCustomerStatus[]).includes(from);
}
