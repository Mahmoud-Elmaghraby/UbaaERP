import { Inject, Injectable } from '@nestjs/common';
import type { SfSessionDto } from '@erp-platform/contracts';
import { STOREFRONT_ENV } from '../../../config/env.provider';
import type { StorefrontEnv } from '../../../config/env';
import { newRefreshToken, sha256 } from '../../../shared/auth/secrets';
import { TokenService } from '../../../shared/auth/token.service';
import type { ResolvedTenant } from '../../../shared/tenancy/tenant-resolver.service';
import { CustomerAccountsRepository, type CustomerRow } from '../infrastructure/customer-accounts.repository';

/** Opens a device session for an active customer: a short access token + a rotating refresh token. */
@Injectable()
export class SessionIssuer {
  constructor(
    private readonly repo: CustomerAccountsRepository,
    private readonly tokens: TokenService,
    @Inject(STOREFRONT_ENV) private readonly env: StorefrontEnv,
  ) {}

  refreshExpiry(now = new Date()): Date {
    return new Date(now.getTime() + this.env.STOREFRONT_REFRESH_TTL_DAYS * 86_400_000);
  }

  async open(tenant: ResolvedTenant, customer: CustomerRow, deviceId: string): Promise<SfSessionDto> {
    const refreshToken = newRefreshToken();
    const sessionId = await this.repo.openSession(this.repo.db(tenant), customer.id, deviceId, sha256(refreshToken), this.refreshExpiry());
    return this.dto(tenant, customer, sessionId, refreshToken);
  }

  async dto(tenant: ResolvedTenant, customer: CustomerRow, sessionId: string, refreshToken: string): Promise<SfSessionDto> {
    const access = await this.tokens.signCustomer({ sub: customer.id, tid: tenant.id, sid: sessionId });
    return {
      accessToken: access.token,
      refreshToken,
      accessExpiresAt: access.expiresAt,
      // Sessions open only for active accounts; a deleted one can't sign in (typed for completeness).
      customer: { id: customer.id, name: customer.name, shopName: customer.shop_name, status: customer.status === 'deleted' ? 'disabled' : customer.status },
    };
  }
}
