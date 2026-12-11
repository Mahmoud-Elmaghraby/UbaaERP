import { Module } from '@nestjs/common';
import { validateEnv } from './config/env';
import { PrismaService } from './database/public/prisma.service';
import { HealthController } from './health/health.controller';
import { StorefrontConnectionManager } from './shared/tenancy/storefront-connection-manager';

/**
 * The storefront backend (docs/product/storefront-phase1-plan.md): a separate service from the ERP (apps/api), with
 * its own database. It reaches the ERP only over HTTP through a connector; it never imports apps/api.
 */
@Module({
  controllers: [HealthController],
  providers: [
    PrismaService,
    {
      provide: StorefrontConnectionManager,
      useFactory: () => new StorefrontConnectionManager(validateEnv(process.env).STOREFRONT_DATABASE_URL),
    },
  ],
})
export class AppModule {}
