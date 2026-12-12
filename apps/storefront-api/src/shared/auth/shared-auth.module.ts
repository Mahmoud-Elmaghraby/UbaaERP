import { Global, Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { ConnectorErrorFilter } from '../errors/connector-error.filter';
import { JwtModule } from '@nestjs/jwt';
import { ThrottlerModule } from '@nestjs/throttler';
import { STOREFRONT_ENV, storefrontEnvProvider } from '../../config/env.provider';
import type { StorefrontEnv } from '../../config/env';
import { PrismaService } from '../../database/public/prisma.service';
import { StorefrontConnectionManager } from '../tenancy/storefront-connection-manager';
import { TenantGuard } from '../tenancy/tenant.guard';
import { TenantResolverService } from '../tenancy/tenant-resolver.service';
import { CustomerAuthGuard, StaffAuthGuard } from './auth.guards';
import { TokenService } from './token.service';

/** Env, database access, tenancy and the storefront's own token realm, shared by every module. */
@Global()
@Module({
  imports: [
    JwtModule.registerAsync({
      useFactory: () => {
        const env = storefrontEnvProvider.useFactory();
        return { secret: env.STOREFRONT_JWT_SECRET };
      },
    }),
    ThrottlerModule.forRootAsync({
      useFactory: () => [{ ttl: 60_000, limit: storefrontEnvProvider.useFactory().STOREFRONT_AUTH_THROTTLE_LIMIT }],
    }),
  ],
  providers: [
    storefrontEnvProvider,
    PrismaService,
    {
      provide: StorefrontConnectionManager,
      inject: [STOREFRONT_ENV],
      useFactory: (env: StorefrontEnv) => new StorefrontConnectionManager(env.STOREFRONT_DATABASE_URL),
    },
    TenantResolverService,
    TenantGuard,
    TokenService,
    CustomerAuthGuard,
    StaffAuthGuard,
    { provide: APP_FILTER, useClass: ConnectorErrorFilter },
  ],
  exports: [STOREFRONT_ENV, PrismaService, StorefrontConnectionManager, TenantResolverService, TenantGuard, TokenService, CustomerAuthGuard, StaffAuthGuard, ThrottlerModule],
})
export class SharedAuthModule {}
