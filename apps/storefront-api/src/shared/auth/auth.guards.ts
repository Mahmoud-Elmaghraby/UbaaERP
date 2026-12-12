import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { AppError } from '../errors/app-error';
import type { StorefrontRequest } from '../tenancy/request-context';
import { StorefrontConnectionManager } from '../tenancy/storefront-connection-manager';
import { TenantGuard } from '../tenancy/tenant.guard';
import { CUSTOMER_AUDIENCE, STAFF_AUDIENCE, TokenService, type CustomerClaims, type StaffClaims } from './token.service';

function bearer(req: StorefrontRequest): string {
  const header = req.header('authorization') ?? '';
  const [scheme, token] = header.split(' ');
  if (scheme?.toLowerCase() !== 'bearer' || !token) throw new AppError(401, 'unauthenticated');
  return token;
}

/**
 * A customer route: tenant header + a customer-audience token for that same tenant, whose session is not revoked and
 * whose account is still active. Checked on every request so a logout, a disable or a revoked device takes effect at
 * once, not when the access token expires.
 */
@Injectable()
export class CustomerAuthGuard implements CanActivate {
  constructor(
    private readonly tenantGuard: TenantGuard,
    private readonly tokens: TokenService,
    private readonly connections: StorefrontConnectionManager,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    await this.tenantGuard.canActivate(ctx);
    const req = ctx.switchToHttp().getRequest<StorefrontRequest>();
    const tenant = req.storefrontTenant!;
    const claims = await this.tokens.verify<CustomerClaims>(bearer(req), CUSTOMER_AUDIENCE);
    if (!claims || claims.tid !== tenant.id) throw new AppError(401, 'unauthenticated');

    const row = await this.connections
      .getClient(tenant.schemaName)
      .selectFrom('customers as c')
      .innerJoin('customer_sessions as s', 's.customer_id', 'c.id')
      .select(['c.id', 'c.status', 'c.source_customer_id', 'c.default_branch_id', 'c.price_list_ref', 's.id as session_id'])
      .where('c.id', '=', claims.sub)
      .where('s.id', '=', claims.sid)
      .where('s.revoked_at', 'is', null)
      .executeTakeFirst();
    if (!row || row.status !== 'active' || !row.source_customer_id || !row.default_branch_id) {
      throw new AppError(401, 'unauthenticated');
    }
    req.customer = {
      id: row.id,
      sessionId: row.session_id,
      sourceCustomerId: row.source_customer_id,
      defaultBranchId: row.default_branch_id,
      priceListRef: row.price_list_ref,
    };
    return true;
  }
}

/** A panel route: tenant header + a staff-audience token for that tenant, from an active staff account. */
@Injectable()
export class StaffAuthGuard implements CanActivate {
  constructor(
    private readonly tenantGuard: TenantGuard,
    private readonly tokens: TokenService,
    private readonly connections: StorefrontConnectionManager,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    await this.tenantGuard.canActivate(ctx);
    const req = ctx.switchToHttp().getRequest<StorefrontRequest>();
    const tenant = req.storefrontTenant!;
    const claims = await this.tokens.verify<StaffClaims>(bearer(req), STAFF_AUDIENCE);
    if (!claims || claims.tid !== tenant.id) throw new AppError(401, 'unauthenticated');

    const staff = await this.connections
      .getClient(tenant.schemaName)
      .selectFrom('staff_users')
      .select(['id', 'name', 'active'])
      .where('id', '=', claims.sub)
      .executeTakeFirst();
    if (!staff?.active) throw new AppError(401, 'unauthenticated');
    req.staff = { id: staff.id, name: staff.name };
    return true;
  }
}
