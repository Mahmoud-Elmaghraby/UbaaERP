import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/public/prisma.service';

export interface ResolvedTenant {
  id: string;
  slug: string;
  schemaName: string;
}

/** The header each white-label app (and the panel) sends: the client's slug from its build config. */
export const TENANT_HEADER = 'x-storefront-tenant';
const CACHE_MS = 60_000;

/** Finds the client (storefront tenant) a request belongs to; only active clients resolve. Cached briefly. */
@Injectable()
export class TenantResolverService {
  private readonly cache = new Map<string, { tenant: ResolvedTenant | null; at: number }>();

  constructor(private readonly prisma: PrismaService) {}

  async bySlug(slug: string): Promise<ResolvedTenant | null> {
    const hit = this.cache.get(slug);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.tenant;
    const row = await this.prisma.storefrontTenant.findUnique({ where: { slug } });
    const tenant = row && row.status === 'active' ? { id: row.id, slug: row.slug, schemaName: row.schemaName } : null;
    this.cache.set(slug, { tenant, at: Date.now() });
    return tenant;
  }
}
