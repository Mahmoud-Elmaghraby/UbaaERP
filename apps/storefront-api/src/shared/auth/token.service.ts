import { Inject, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { StorefrontEnv } from '../../config/env';
import { STOREFRONT_ENV } from '../../config/env.provider';

/**
 * The storefront's own token realm (plan §5): its own secret, issuer and one audience per kind of user. The ERP never
 * accepts these (different secret and audience), and a customer token is never accepted on a panel route nor the
 * reverse.
 */
export const TOKEN_ISSUER = 'ubaa-storefront';
export const CUSTOMER_AUDIENCE = 'storefront-app';
export const STAFF_AUDIENCE = 'storefront-panel';

export interface CustomerClaims {
  sub: string; // customer id
  tid: string; // storefront tenant id
  sid: string; // customer_sessions id (revoking the session revokes the access token at once)
}

export interface StaffClaims {
  sub: string; // staff_users id
  tid: string;
}

@Injectable()
export class TokenService {
  constructor(
    private readonly jwt: JwtService,
    @Inject(STOREFRONT_ENV) private readonly env: Pick<StorefrontEnv, 'STOREFRONT_ACCESS_TTL_SECONDS' | 'STOREFRONT_STAFF_TTL_SECONDS'>,
  ) {}

  async signCustomer(claims: CustomerClaims): Promise<{ token: string; expiresAt: Date }> {
    return this.sign(claims, CUSTOMER_AUDIENCE, this.env.STOREFRONT_ACCESS_TTL_SECONDS);
  }

  async signStaff(claims: StaffClaims): Promise<{ token: string; expiresAt: Date }> {
    return this.sign(claims, STAFF_AUDIENCE, this.env.STOREFRONT_STAFF_TTL_SECONDS);
  }

  /** Null when the signature, issuer, audience or expiry is wrong. */
  async verify<T extends object>(token: string, audience: string): Promise<T | null> {
    try {
      return await this.jwt.verifyAsync<T>(token, { issuer: TOKEN_ISSUER, audience, algorithms: ['HS256'] });
    } catch {
      return null;
    }
  }

  private async sign(claims: object, audience: string, ttlSeconds: number) {
    const token = await this.jwt.signAsync({ ...claims }, { issuer: TOKEN_ISSUER, audience, expiresIn: ttlSeconds, algorithm: 'HS256' });
    return { token, expiresAt: new Date(Date.now() + ttlSeconds * 1000) };
  }
}
