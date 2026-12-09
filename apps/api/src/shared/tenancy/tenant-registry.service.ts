import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { AuthenticationError } from '../errors/domain-errors';

/**
 * Whether a schema name is a registered company (public.tenants), for the sign-in routes that take the schema from
 * the `x-tenant-schema` header before anyone is logged in (security review 2026-12-09):
 *  - a removed company's leftover schema can't be signed in to;
 *  - a made-up name never reaches TenantConnectionManager, which would keep a connection pool for it for good.
 * Known names are remembered; an unknown one costs one indexed lookup (those routes are rate-limited).
 */
@Injectable()
export class TenantRegistryService {
  private readonly known = new Set<string>();

  constructor(private readonly prisma: PrismaService) {}

  async assertRegistered(schemaName: string): Promise<void> {
    if (this.known.has(schemaName)) return;
    const tenant = await this.prisma.tenant.findUnique({ where: { schemaName }, select: { id: true } });
    if (!tenant) throw new AuthenticationError('Unknown company.', { code: 'AUTH.UNKNOWN_TENANT' });
    this.known.add(schemaName);
  }

  /** A company removed from public.tenants stops being remembered. */
  forget(schemaName: string): void {
    this.known.delete(schemaName);
  }
}
