import { Module } from '@nestjs/common';
import { InventoryModule } from '../inventory/inventory.module';
import { SalesModule } from '../sales/sales.module';
import { IntegrationKeysService } from './application/integration-keys.service';
import { IntegrationReadService } from './application/integration-read.service';
import { IntegrationOrdersService } from './application/integration-orders.service';
import { WebhookSubscriptionsService } from './application/webhook-subscriptions.service';
import { WebhookOutboxListener } from './infrastructure/webhook-outbox.listener';
import { WebhookSenderService } from './infrastructure/webhook-sender.service';
import { IntegrationWebhooksController } from './presentation/integration-webhooks.controller';
import { IntegrationKeyGuard } from './presentation/integration-key.guard';
import { IntegrationKeysController } from './presentation/integration-keys.controller';
import { IntegrationV1Controller } from './presentation/integration-v1.controller';

/**
 * Integrations (docs/product/storefront-phase1-plan.md §4): API keys and the versioned integration API an outside
 * system (the client's ordering app backend) uses. Plan-gated by 'storefront'. Talks to other modules only through
 * their public services and the outbox — never Accounting directly (CLAUDE.md §2.6).
 */
@Module({
  imports: [SalesModule, InventoryModule],
  controllers: [IntegrationKeysController, IntegrationV1Controller, IntegrationWebhooksController],
  providers: [
    IntegrationKeysService,
    IntegrationKeyGuard,
    IntegrationReadService,
    IntegrationOrdersService,
    WebhookSubscriptionsService,
    WebhookOutboxListener,
    WebhookSenderService,
  ],
})
export class IntegrationsModule {}
