import { Inject, Injectable } from '@nestjs/common';
import { STOREFRONT_ENV } from '../../config/env.provider';
import type { StorefrontEnv } from '../../config/env';
import { PrismaService } from '../../database/public/prisma.service';
import { ConfigCipher } from '../../shared/crypto/config-cipher';
import { AppError } from '../../shared/errors/app-error';
import type { ResolvedTenant } from '../../shared/tenancy/tenant-resolver.service';
import type { StorefrontConnector } from './connector';
import { UbaaConnector, type UbaaConnectorConfig } from './ubaa/ubaa-connector';

/**
 * Hands out the connector for a client, from its row in sf_tenants: the type, and the settings its staff saved in
 * the panel (AES-256-GCM encrypted). A client not connected yet fails with `connector_not_configured`. Built
 * connectors are cached per client until its settings change (updated_at). Tests replace this provider with one
 * returning a FakeConnector.
 */
@Injectable()
export class ConnectorRegistry {
  private readonly cipher: ConfigCipher;
  private readonly cache = new Map<string, { at: number; connector: StorefrontConnector }>();

  constructor(
    private readonly prisma: PrismaService,
    @Inject(STOREFRONT_ENV) env: StorefrontEnv,
  ) {
    this.cipher = new ConfigCipher(env.STOREFRONT_SECRETS_KEY);
  }

  async forTenant(tenant: ResolvedTenant): Promise<StorefrontConnector> {
    const row = await this.prisma.storefrontTenant.findUnique({
      where: { id: tenant.id },
      select: { connectorType: true, connectorConfig: true, updatedAt: true },
    });
    if (!row?.connectorConfig) throw new AppError(503, 'connector_not_configured', { tenant: tenant.slug });
    const hit = this.cache.get(tenant.id);
    if (hit && hit.at === row.updatedAt.getTime()) return hit.connector;
    if (row.connectorType !== 'ubaa') throw new AppError(503, 'connector_not_configured', { tenant: tenant.slug, type: row.connectorType });
    const connector = new UbaaConnector(JSON.parse(this.cipher.decrypt(row.connectorConfig)) as UbaaConnectorConfig);
    this.cache.set(tenant.id, { at: row.updatedAt.getTime(), connector });
    return connector;
  }

  /** Saves a client's Ubaa settings (encrypted); the next call builds a fresh connector. */
  async saveUbaaConfig(tenant: ResolvedTenant, config: UbaaConnectorConfig): Promise<void> {
    await this.prisma.storefrontTenant.update({
      where: { id: tenant.id },
      data: { connectorType: 'ubaa', connectorConfig: this.cipher.encrypt(JSON.stringify(config)) },
    });
    this.cache.delete(tenant.id);
  }

  /** What the panel shows: where it points and the key's start — never the key or the secret. */
  async describe(tenant: ResolvedTenant): Promise<{ connected: boolean; baseUrl: string | null; keyPrefix: string | null }> {
    const row = await this.prisma.storefrontTenant.findUnique({ where: { id: tenant.id }, select: { connectorConfig: true } });
    if (!row?.connectorConfig) return { connected: false, baseUrl: null, keyPrefix: null };
    const config = JSON.parse(this.cipher.decrypt(row.connectorConfig)) as UbaaConnectorConfig;
    return { connected: true, baseUrl: config.baseUrl, keyPrefix: config.apiKey.slice(0, 12) };
  }
}
