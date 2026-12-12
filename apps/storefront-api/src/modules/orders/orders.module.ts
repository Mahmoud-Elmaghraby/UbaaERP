import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module';
import { WebhookInboxService } from '../webhooks/webhook-inbox.service';
import { WebhooksController } from '../webhooks/webhooks.controller';
import { OrderPushService } from './application/order-push.service';
import { OrderPushWorker } from './application/order-push.worker';
import { OrdersService } from './application/orders.service';
import { AppOrdersController, PanelOrdersController } from './presentation/orders.controllers';

/** Orders: place (idempotent), push to the source, status history; and the source's status webhooks (plan §2.4, §4.5). */
@Module({
  imports: [CatalogModule],
  controllers: [AppOrdersController, PanelOrdersController, WebhooksController],
  providers: [OrdersService, OrderPushService, OrderPushWorker, WebhookInboxService],
  exports: [OrderPushService, WebhookInboxService],
})
export class OrdersModule {}
