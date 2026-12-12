import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import type { StorefrontEnv } from '../../../config/env';
import { STOREFRONT_ENV } from '../../../config/env.provider';
import { PrismaService } from '../../../database/public/prisma.service';
import { CatalogSyncService } from './catalog-sync.service';

/**
 * Re-syncs every connected client on an interval (STOREFRONT_SYNC_INTERVAL_SECONDS; 0 = off, as in tests). A client
 * already syncing elsewhere is skipped by the service's advisory lock; one client failing never stops the others.
 */
@Injectable()
export class CatalogSyncWorker implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(CatalogSyncWorker.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly sync: CatalogSyncService,
    @Inject(STOREFRONT_ENV) private readonly env: StorefrontEnv,
  ) {}

  onApplicationBootstrap(): void {
    const seconds = this.env.STOREFRONT_SYNC_INTERVAL_SECONDS;
    if (seconds > 0) this.timer = setInterval(() => void this.tick(), seconds * 1000);
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const tenants = await this.prisma.storefrontTenant.findMany({ where: { status: 'active', connectorConfig: { not: null } } });
      for (const t of tenants) {
        try {
          await this.sync.syncAll({ id: t.id, slug: t.slug, schemaName: t.schemaName });
        } catch (err) {
          this.logger.warn(`[sync] ${t.slug}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    } finally {
      this.running = false;
    }
  }
}
