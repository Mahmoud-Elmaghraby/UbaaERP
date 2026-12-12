import 'dotenv/config';
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { validateEnv } from './config/env';

async function bootstrap(): Promise<void> {
  const env = validateEnv(process.env);
  // rawBody: webhook signatures are checked over the exact bytes the source sent.
  const app = await NestFactory.create(AppModule, { rawBody: true });
  app.use(helmet());
  if (env.STOREFRONT_CORS_ORIGINS.length > 0) {
    app.enableCors({ origin: env.STOREFRONT_CORS_ORIGINS, allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key', 'x-storefront-tenant'] });
  }
  app.enableShutdownHooks();
  await app.listen(env.STOREFRONT_PORT);
  console.log(`[storefront-api] listening on ${env.STOREFRONT_PORT}`);
}

void bootstrap();
