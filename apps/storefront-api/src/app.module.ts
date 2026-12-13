import { Module } from '@nestjs/common';
import { HealthController } from './health/health.controller';
import { CatalogModule } from './modules/catalog/catalog.module';
import { ConnectorsModule } from './modules/connectors/connectors.module';
import { CustomersModule } from './modules/customers/customers.module';
import { AccountModule } from './modules/account/account.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { OrdersModule } from './modules/orders/orders.module';
import { ShopModule } from './modules/shop/shop.module';
import { SharedAuthModule } from './shared/auth/shared-auth.module';

/**
 * The storefront backend (docs/product/storefront-phase1-plan.md): a separate service from the ERP (apps/api), with
 * its own database. It reaches the ERP only over HTTP through a connector; it never imports apps/api.
 */
@Module({
  imports: [SharedAuthModule, ConnectorsModule, CustomersModule, CatalogModule, OrdersModule, AccountModule, NotificationsModule, ShopModule],
  controllers: [HealthController],
})
export class AppModule {}
