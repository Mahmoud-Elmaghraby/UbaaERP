import { CanActivate, ExecutionContext, ForbiddenException, Injectable, SetMetadata, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { IntegrationScope } from '@erp-platform/contracts';
import { sql } from 'kysely';
import { PrismaService } from '../../../shared/database/prisma.service';
import { FEATURE_KEYS } from '../../../shared/plans/feature-catalog';
import { PlanResolverService } from '../../../shared/plans/plan-resolver.service';
import { TenantFeatureTogglesRepository } from '../../../shared/plans/tenant-feature-toggles.repository';
import { TenantConnectionManager } from '../../../shared/tenancy/tenant-connection-manager';
import { hasScope, parseIntegrationKey, secretMatches } from '../domain/integration-key';

export const INTEGRATION_SCOPE_METADATA_KEY = 'requiredIntegrationScope';
export const RequireIntegrationScope = (scope: IntegrationScope): MethodDecorator => SetMetadata(INTEGRATION_SCOPE_METADATA_KEY, scope);

/** What the guard attaches to an integration request: the tenant the key belongs to, and the key itself. */
export interface IntegrationPrincipal {
  tenantId: string;
  tenantName: string;
  schema: string;
  keyId: string;
  keyName: string;
  scopes: string[];
}

/**
 * Authenticates /integration/v1 calls with an integration API key instead of a user JWT (storefront plan §4.1–4.2),
 * and applies PlanFeatureGuard's two layers for the 'storefront' module itself, since there is no JWT carrying
 * `features` here (CLAUDE.md §2.8):
 *   1. the tenant's plan must include 'storefront' — every method;
 *   2. the tenant must not have switched it off in Settings › Modules — writes only (reads of what exists stay
 *      possible, as with PlanFeatureGuard).
 * Then the route's scope. A revoked key fails at once (checked on every call). Every refusal before the key is
 * proven is a bare 401: nothing tells a caller whether the tenant or the key exists.
 */
@Injectable()
export class IntegrationKeyGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
    private readonly connections: TenantConnectionManager,
    private readonly plans: PlanResolverService,
    private readonly toggles: TenantFeatureTogglesRepository,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<{ headers: Record<string, string | undefined>; method: string; integration?: IntegrationPrincipal }>();
    const [scheme, token] = (req.headers.authorization ?? '').split(' ');
    const parsed = scheme?.toLowerCase() === 'bearer' && token ? parseIntegrationKey(token) : null;
    if (!parsed) throw new UnauthorizedException({ code: 'INTEGRATION.INVALID_KEY' });

    const tenant = await this.prisma.tenant.findUnique({ where: { id: parsed.tenantId }, select: { name: true, schemaName: true } });
    if (!tenant) throw new UnauthorizedException({ code: 'INTEGRATION.INVALID_KEY' });
    const db = this.connections.getClient(tenant.schemaName);
    const key = await db
      .selectFrom('integration_api_keys')
      .select(['id', 'name', 'key_hash', 'scopes', 'revoked_at', 'last_used_at'])
      .where('id', '=', parsed.keyId)
      .executeTakeFirst();
    if (!key || key.revoked_at || !secretMatches(parsed.secret, key.key_hash)) {
      throw new UnauthorizedException({ code: 'INTEGRATION.INVALID_KEY' });
    }

    const granted = await this.plans.resolveFeatureKeysForSchema(tenant.schemaName);
    if (!granted.includes(FEATURE_KEYS.STOREFRONT)) {
      throw new ForbiddenException({ code: 'INTEGRATION.MODULE_NOT_IN_PLAN', message: 'This tenant\'s plan does not include the "storefront" module.' });
    }
    if (req.method !== 'GET') {
      const disabled = await this.toggles.listDisabledFeatureKeys(db);
      if (disabled.includes(FEATURE_KEYS.STOREFRONT)) {
        throw new ForbiddenException({ code: 'INTEGRATION.MODULE_OFF', message: 'The "storefront" module has been turned off in this tenant\'s settings.' });
      }
    }

    const scope = this.reflector.get<IntegrationScope | undefined>(INTEGRATION_SCOPE_METADATA_KEY, context.getHandler());
    if (scope && !hasScope(key.scopes, scope)) {
      throw new ForbiddenException({ code: 'INTEGRATION.MISSING_SCOPE', message: `This key lacks the "${scope}" scope.` });
    }

    // At most one write a minute per key, not one per call.
    if (!key.last_used_at || Date.now() - key.last_used_at.getTime() > 60_000) {
      await db.updateTable('integration_api_keys').set({ last_used_at: sql<Date>`now()` }).where('id', '=', key.id).execute();
    }
    req.integration = { tenantId: parsed.tenantId, tenantName: tenant.name, schema: tenant.schemaName, keyId: key.id, keyName: key.name, scopes: key.scopes };
    return true;
  }
}
