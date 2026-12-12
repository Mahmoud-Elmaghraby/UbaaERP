import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../../src/app.module';

/** The sign-in routes are rate-limited per client IP (on top of the per-account lockout). */
describe('auth rate limit', () => {
  let app: INestApplication;

  beforeAll(async () => {
    process.env.STOREFRONT_AUTH_THROTTLE_LIMIT = '2';
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    delete process.env.STOREFRONT_AUTH_THROTTLE_LIMIT;
  });

  it('answers 429 past the limit', async () => {
    const send = () => request(app.getHttpServer()).post('/app/v1/auth/login').set('x-storefront-tenant', 'no-such-client').send({});
    expect((await send()).status).toBe(404);
    expect((await send()).status).toBe(404);
    expect((await send()).status).toBe(429);
  });
});
