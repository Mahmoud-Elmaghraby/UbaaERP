import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { AppError } from '../errors/app-error';
import type { StorefrontRequest } from './request-context';
import { TENANT_HEADER, TenantResolverService } from './tenant-resolver.service';

/** Resolves the client from the tenant header; unknown or suspended clients get 404 (nothing to reveal). */
@Injectable()
export class TenantGuard implements CanActivate {
  constructor(private readonly tenants: TenantResolverService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<StorefrontRequest>();
    const slug = req.header(TENANT_HEADER)?.trim().toLowerCase();
    const tenant = slug ? await this.tenants.bySlug(slug) : null;
    if (!tenant) throw new AppError(404, 'unknown_storefront');
    req.storefrontTenant = tenant;
    return true;
  }
}
