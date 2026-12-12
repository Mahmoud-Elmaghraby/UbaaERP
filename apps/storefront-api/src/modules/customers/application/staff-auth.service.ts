import { Injectable } from '@nestjs/common';
import type { SfStaffLoginInput, SfStaffSessionDto } from '@erp-platform/contracts';
import { AppError } from '../../../shared/errors/app-error';
import { verifySecret } from '../../../shared/auth/secrets';
import { TokenService } from '../../../shared/auth/token.service';
import type { ResolvedTenant } from '../../../shared/tenancy/tenant-resolver.service';
import { afterFailedAttempt, isLocked } from '../domain/account-policy';
import { CustomerAccountsRepository } from '../infrastructure/customer-accounts.repository';

/** Panel sign-in for the client's staff: one access token per shift (no refresh token), same lockout as customers. */
@Injectable()
export class StaffAuthService {
  constructor(
    private readonly repo: CustomerAccountsRepository,
    private readonly tokens: TokenService,
  ) {}

  async login(tenant: ResolvedTenant, input: SfStaffLoginInput): Promise<SfStaffSessionDto> {
    const db = this.repo.db(tenant);
    const now = new Date();
    const staff = await this.repo.findStaffByEmail(db, input.email);
    if (staff && isLocked({ failedLogins: staff.failed_logins, lockedUntil: staff.locked_until }, now)) {
      throw new AppError(423, 'account_locked', { lockedUntil: staff.locked_until });
    }
    const ok = await verifySecret(input.password, staff?.password_hash ?? null);
    if (!staff || !ok || !staff.active) {
      if (staff && !ok) {
        const next = afterFailedAttempt({ failedLogins: staff.failed_logins, lockedUntil: staff.locked_until }, now);
        await this.repo.updateStaffAttempts(db, staff.id, next.failedLogins, next.lockedUntil);
      }
      throw new AppError(401, 'invalid_credentials');
    }
    if (staff.failed_logins > 0 || staff.locked_until) await this.repo.updateStaffAttempts(db, staff.id, 0, null);
    const access = await this.tokens.signStaff({ sub: staff.id, tid: tenant.id });
    return { accessToken: access.token, accessExpiresAt: access.expiresAt, staff: { id: staff.id, name: staff.name, email: staff.email } };
  }
}
