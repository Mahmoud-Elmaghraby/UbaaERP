import { afterFailedAttempt, canApply, inviteExpiry, isLocked, LOCKOUT_MINUTES, resetExpiry, signInRefusal, wipedAccount } from './account-policy';

const now = new Date('2026-12-12T10:00:00Z');
const minutes = (n: number) => new Date(now.getTime() + n * 60_000);

describe('account policy', () => {
  it('locks on the 5th failure in a row, for 15 minutes', () => {
    let state = { failedLogins: 0, lockedUntil: null as Date | null };
    for (let i = 1; i <= 4; i++) {
      state = afterFailedAttempt(state, now);
      expect(state).toEqual({ failedLogins: i, lockedUntil: null });
    }
    state = afterFailedAttempt(state, now);
    expect(state).toEqual({ failedLogins: 0, lockedUntil: minutes(LOCKOUT_MINUTES) });
    expect(isLocked(state, minutes(14))).toBe(true);
    expect(isLocked(state, minutes(15))).toBe(false);
  });

  it('starts a fresh count once a lock ran out', () => {
    expect(afterFailedAttempt({ failedLogins: 3, lockedUntil: minutes(-1) }, now)).toEqual({ failedLogins: 1, lockedUntil: null });
  });

  it('gives an invite 7 days', () => {
    expect(inviteExpiry(now)).toEqual(new Date('2026-12-19T10:00:00Z'));
  });

  it('lets only an active account sign in', () => {
    expect(signInRefusal('active')).toBeNull();
    expect(signInRefusal('pending_approval')).toBe('pending_approval');
    expect(signInRefusal('rejected')).toBe('rejected');
    expect(signInRefusal('disabled')).toBe('disabled');
    expect(signInRefusal('invited')).toBe('invite_not_accepted');
  });

  it('allows staff actions only from their starting statuses', () => {
    expect(canApply('approve', 'pending_approval')).toBe(true);
    expect(canApply('approve', 'active')).toBe(false);
    expect(canApply('reject', 'invited')).toBe(false);
    expect(canApply('disable', 'active')).toBe(true);
    expect(canApply('disable', 'disabled')).toBe(false);
    expect(canApply('enable', 'disabled')).toBe(true);
    expect(canApply('reinvite', 'invited')).toBe(true);
    expect(canApply('reinvite', 'active')).toBe(false);
  });

  it('a reset code works for 24 hours, only on an active account', () => {
    const now = new Date('2026-12-13T10:00:00Z');
    expect(resetExpiry(now).toISOString()).toBe('2026-12-14T10:00:00.000Z');
    expect(canApply('resetPassword', 'active')).toBe(true);
    for (const s of ['invited', 'pending_approval', 'rejected', 'disabled', 'deleted'] as const) expect(canApply('resetPassword', s)).toBe(false);
  });

  it('a deleted account accepts no staff action and never signs in', () => {
    for (const a of ['approve', 'reject', 'disable', 'enable', 'reinvite', 'resetPassword'] as const) expect(canApply(a, 'deleted')).toBe(false);
    expect(signInRefusal('deleted')).toBe('disabled');
  });

  it('deleting wipes everything that identifies or signs in, and frees the phone and the link', () => {
    const now = new Date('2026-12-13T10:00:00Z');
    const wiped = wipedAccount('a1b2', now);
    expect(wiped).toMatchObject({ status: 'deleted', phone: 'deleted:a1b2', name: '', shop_name: null, source_customer_id: null, password_hash: null, reset_code_hash: null, deleted_at: now });
  });
});
