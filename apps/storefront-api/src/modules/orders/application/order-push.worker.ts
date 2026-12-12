import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import type { StorefrontEnv } from '../../../config/env';
import { STOREFRONT_ENV } from '../../../config/env.provider';
import { PrismaService } from '../../../database/public/prisma.service';
import { WebhookInboxService } from '../../webhooks/webhook-inbox.service';
import { OrderPushService } from './order-push.service';

/**
 * Polls every connected client every STOREFRONT_PUSH_INTERVAL_SECONDS (0 = off, as in tests): pushes due orders, then
 * re-applies webhook events that arrived before their order's push answer was stored. One client failing never
 * stops the others.
 */
@Injectable()
export class OrderPushWorker implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(OrderPushWorker.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly push: OrderPushService,
    private readonly inbox: WebhookInboxService,
    @Inject(STOREFRONT_ENV) private readonly env: StorefrontEnv,
  ) {}

  onApplicationBootstrap(): void {
    const seconds = this.env.STOREFRONT_PUSH_INTERVAL_SECONDS;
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
        const tenant = { id: t.id, slug: t.slug, schemaName: t.schemaName };
        try {
          await this.push.pushDue(tenant);
          await this.inbox.processPending(tenant);
        } catch (err) {
          this.logger.warn(`[push] ${t.slug}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    } finally {
      this.running = false;
    }
  }
}
