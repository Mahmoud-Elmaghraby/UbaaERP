import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import type { StorefrontEnv } from '../../../config/env';
import { STOREFRONT_ENV } from '../../../config/env.provider';
import { PrismaService } from '../../../database/public/prisma.service';
import { NotificationDispatchService } from './notification-dispatch.service';

/** Every STOREFRONT_NOTIFY_INTERVAL_SECONDS (0 = off): send due notifications, then read receipts. One client failing never stops the others. */
@Injectable()
export class NotificationsWorker implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(NotificationsWorker.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly dispatch: NotificationDispatchService,
    @Inject(STOREFRONT_ENV) private readonly env: StorefrontEnv,
  ) {}

  onApplicationBootstrap(): void {
    const seconds = this.env.STOREFRONT_NOTIFY_INTERVAL_SECONDS;
    if (seconds > 0) this.timer = setInterval(() => void this.tick(), seconds * 1000);
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const tenants = await this.prisma.storefrontTenant.findMany({ where: { status: 'active' } });
      for (const t of tenants) {
        const tenant = { id: t.id, slug: t.slug, schemaName: t.schemaName };
        try {
          await this.dispatch.dispatchDue(tenant);
          await this.dispatch.checkReceipts(tenant);
        } catch (err) {
          this.logger.warn(`[notify] ${t.slug}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    } finally {
      this.running = false;
    }
  }
}
