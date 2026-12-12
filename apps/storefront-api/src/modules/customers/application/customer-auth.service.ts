import { Injectable } from '@nestjs/common';
import type { SfAcceptInviteInput, SfLoginInput, SfRefreshInput, SfSessionDto, SfSignupInput } from '@erp-platform/contracts';
import { AppError, isUniqueViolation } from '../../../shared/errors/app-error';
import { hashSecret, newRefreshToken, sha256, verifySecret } from '../../../shared/auth/secrets';
import type { ResolvedTenant } from '../../../shared/tenancy/tenant-resolver.service';
import { afterFailedAttempt, isLocked, signInRefusal } from '../domain/account-policy';
import { CustomerAccountsRepository, type CustomerRow } from '../infrastructure/customer-accounts.repository';
import { SessionIssuer } from './session-issuer';

/**
 * The customer's own sign-in (plan §5, owner 2026-12-11): accept a staff invite, or sign up and wait for staff to
 * approve and link the account. No SMS check exists, so a phone number alone never proves anything: an account only
 * becomes active through staff (an invite they issued, or an approval).
 */
@Injectable()
export class CustomerAuthService {
  constructor(
    private readonly repo: CustomerAccountsRepository,
    private readonly sessions: SessionIssuer,
  ) {}

  async signup(tenant: ResolvedTenant, input: SfSignupInput): Promise<{ status: 'pending_approval' }> {
    const db = this.repo.db(tenant);
    const passwordHash = await hashSecret(input.password);
    const existing = await this.repo.findByPhone(db, input.phone);
    if (existing && existing.status !== 'rejected') throw new AppError(409, 'phone_taken');
    try {
      if (existing) {
        // A rejected request may apply again; it goes back to the queue as a fresh request.
        await this.repo.update(db, existing.id, {
          name: input.name,
          shop_name: input.shopName,
          origin: 'signup',
          status: 'pending_approval',
          password_hash: passwordHash,
          rejected_reason: null,
          failed_logins: 0,
          locked_until: null,
        });
      } else {
        await this.repo.insert(db, {
          phone: input.phone,
          name: input.name,
          shop_name: input.shopName,
          origin: 'signup',
          status: 'pending_approval',
          source_customer_id: null,
          price_list_ref: null,
          default_branch_id: null,
          password_hash: passwordHash,
          invite_code_hash: null,
          invite_expires_at: null,
          approved_by: null,
          approved_at: null,
          rejected_reason: null,
          locked_until: null,
        });
      }
    } catch (err) {
      if (isUniqueViolation(err)) throw new AppError(409, 'phone_taken');
      throw err;
    }
    return { status: 'pending_approval' };
  }

  async acceptInvite(tenant: ResolvedTenant, input: SfAcceptInviteInput): Promise<SfSessionDto> {
    const db = this.repo.db(tenant);
    const now = new Date();
    const customer = await this.repo.findByPhone(db, input.phone);
    const usable = customer?.status === 'invited' ? customer : undefined;
    if (usable) this.refuseIfLocked(usable, now);

    const codeOk = await verifySecret(input.inviteCode, usable?.invite_code_hash ?? null);
    if (!usable || !codeOk) {
      if (usable) await this.recordFailure(tenant, usable, now);
      throw new AppError(401, 'invalid_invite');
    }
    if (!usable.invite_expires_at || usable.invite_expires_at.getTime() <= now.getTime()) {
      throw new AppError(410, 'invite_expired');
    }

    const activated = await this.repo.update(db, usable.id, {
      status: 'active',
      password_hash: await hashSecret(input.password),
      invite_code_hash: null,
      invite_expires_at: null,
      failed_logins: 0,
      locked_until: null,
    });
    return this.sessions.open(tenant, activated, input.deviceId);
  }

  async login(tenant: ResolvedTenant, input: SfLoginInput): Promise<SfSessionDto> {
    const db = this.repo.db(tenant);
    const now = new Date();
    const customer = await this.repo.findByPhone(db, input.phone);
    if (customer) this.refuseIfLocked(customer, now);

    const ok = await verifySecret(input.password, customer?.password_hash ?? null);
    if (!customer || !ok) {
      if (customer) await this.recordFailure(tenant, customer, now);
      throw new AppError(401, 'invalid_credentials');
    }
    // The status is revealed only to someone who knows the password.
    const refusal = signInRefusal(customer.status);
    if (refusal) throw new AppError(403, refusal);

    const current = customer.failed_logins > 0 || customer.locked_until ? await this.repo.update(db, customer.id, { failed_logins: 0, locked_until: null }) : customer;
    return this.sessions.open(tenant, current, input.deviceId);
  }

  /**
   * Refresh-token rotation: each refresh token works once. Presenting the token a rotation already replaced means it
   * was copied, so the whole device session is revoked.
   */
  async refresh(tenant: ResolvedTenant, input: SfRefreshInput): Promise<SfSessionDto> {
    const db = this.repo.db(tenant);
    const oldHash = sha256(input.refreshToken);
    const session = await this.repo.findSessionByRefreshHash(db, oldHash);
    if (!session) {
      const replayed = await this.repo.findSessionByPreviousHash(db, oldHash);
      if (replayed) await this.repo.revokeSession(db, replayed.customer_id, replayed.id);
      throw new AppError(401, 'invalid_refresh_token');
    }
    if (session.revoked_at || session.expires_at.getTime() <= Date.now() || session.device_id !== input.deviceId) {
      throw new AppError(401, 'invalid_refresh_token');
    }
    const customer = await this.repo.findById(db, session.customer_id);
    if (!customer || customer.status !== 'active') {
      await this.repo.revokeSession(db, session.customer_id, session.id);
      throw new AppError(401, 'invalid_refresh_token');
    }

    const refreshToken = newRefreshToken();
    const rotated = await this.repo.rotateSession(db, session.id, oldHash, sha256(refreshToken), this.sessions.refreshExpiry());
    if (!rotated) throw new AppError(401, 'invalid_refresh_token');
    return this.sessions.dto(tenant, customer, session.id, refreshToken);
  }

  async logout(tenant: ResolvedTenant, customerId: string, sessionId: string): Promise<void> {
    await this.repo.revokeSession(this.repo.db(tenant), customerId, sessionId);
  }

  async listSessions(tenant: ResolvedTenant, customerId: string, currentSessionId: string) {
    const rows = await this.repo.listLiveSessions(this.repo.db(tenant), customerId);
    return rows.map((r) => ({ id: r.id, deviceId: r.device_id, createdAt: r.created_at, lastSeenAt: r.last_seen_at, current: r.id === currentSessionId }));
  }

  /** Revoke one of the customer's own devices; another customer's session id is simply not found. */
  async revokeSession(tenant: ResolvedTenant, customerId: string, sessionId: string): Promise<void> {
    const revoked = await this.repo.revokeSession(this.repo.db(tenant), customerId, sessionId);
    if (!revoked) throw new AppError(404, 'session_not_found');
  }

  private refuseIfLocked(customer: CustomerRow, now: Date): void {
    if (isLocked({ failedLogins: customer.failed_logins, lockedUntil: customer.locked_until }, now)) {
      throw new AppError(423, 'account_locked', { lockedUntil: customer.locked_until });
    }
  }

  private async recordFailure(tenant: ResolvedTenant, customer: CustomerRow, now: Date): Promise<void> {
    const next = afterFailedAttempt({ failedLogins: customer.failed_logins, lockedUntil: customer.locked_until }, now);
    await this.repo.update(this.repo.db(tenant), customer.id, { failed_logins: next.failedLogins, locked_until: next.lockedUntil });
  }
}
