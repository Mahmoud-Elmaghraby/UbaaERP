import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { IntegrationCreateKeyInput, IntegrationKeyCreatedDto, IntegrationKeyDto, IntegrationScope } from '@erp-platform/contracts';
import { sql } from 'kysely';
import { PrismaService } from '../../../shared/database/prisma.service';
import { NotFoundError } from '../../../shared/errors/domain-errors';
import { TenantConnectionManager } from '../../../shared/tenancy/tenant-connection-manager';
import { newIntegrationKey } from '../domain/integration-key';

/** Create (shown once), list and revoke a tenant's integration API keys (storefront plan §4.2, §4.6). */
@Injectable()
export class IntegrationKeysService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly connections: TenantConnectionManager,
  ) {}

  async list(schema: string): Promise<IntegrationKeyDto[]> {
    const rows = await this.connections.getClient(schema).selectFrom('integration_api_keys').selectAll().orderBy('created_at', 'desc').execute();
    return rows.map(toDto);
  }

  async create(schema: string, userId: string, input: IntegrationCreateKeyInput): Promise<IntegrationKeyCreatedDto> {
    const tenant = await this.prisma.tenant.findUniqueOrThrow({ where: { schemaName: schema }, select: { id: true } });
    const id = randomUUID();
    const { key, secretHash, prefix } = newIntegrationKey(tenant.id, id);
    const row = await this.connections
      .getClient(schema)
      .insertInto('integration_api_keys')
      .values({ id, name: input.name, key_prefix: prefix, key_hash: secretHash, scopes: [...new Set(input.scopes)], created_by: userId, last_used_at: null, revoked_at: null, revoked_by: null })
      .returningAll()
      .executeTakeFirstOrThrow();
    return { ...toDto(row), key };
  }

  async revoke(schema: string, userId: string, id: string): Promise<IntegrationKeyDto> {
    const row = await this.connections
      .getClient(schema)
      .updateTable('integration_api_keys')
      .set({ revoked_at: sql<Date>`now()`, revoked_by: userId })
      .where('id', '=', id)
      .where('revoked_at', 'is', null)
      .returningAll()
      .executeTakeFirst();
    if (!row) throw new NotFoundError('Integration key not found or already revoked.', { code: 'INTEGRATION_KEY.NOT_FOUND' });
    return toDto(row);
  }
}

function toDto(r: { id: string; name: string; key_prefix: string; scopes: string[]; created_at: Date; last_used_at: Date | null; revoked_at: Date | null }): IntegrationKeyDto {
  return { id: r.id, name: r.name, keyPrefix: r.key_prefix, scopes: r.scopes as IntegrationScope[], createdAt: r.created_at, lastUsedAt: r.last_used_at, revokedAt: r.revoked_at };
}
