import { validateEnv } from './env';

const SECRET = 'x'.repeat(32);

describe('validateEnv', () => {
  it('accepts a postgres URL and a secret, and defaults the rest', () => {
    expect(validateEnv({ STOREFRONT_DATABASE_URL: 'postgresql://u:p@localhost:5434/storefront', STOREFRONT_JWT_SECRET: SECRET })).toEqual({
      STOREFRONT_DATABASE_URL: 'postgresql://u:p@localhost:5434/storefront',
      STOREFRONT_PORT: 3100,
      STOREFRONT_JWT_SECRET: SECRET,
      STOREFRONT_ACCESS_TTL_SECONDS: 900,
      STOREFRONT_REFRESH_TTL_DAYS: 60,
      STOREFRONT_STAFF_TTL_SECONDS: 28800,
      STOREFRONT_AUTH_THROTTLE_LIMIT: 20,
      STOREFRONT_SYNC_INTERVAL_SECONDS: 900,
      STOREFRONT_PUSH_INTERVAL_SECONDS: 5,
      STOREFRONT_NOTIFY_INTERVAL_SECONDS: 5,
      STOREFRONT_EXPO_PUSH_URL: 'https://exp.host/--/api/v2/push',
      STOREFRONT_CORS_ORIGINS: [],
    });
  });

  it('splits the CORS origins and rejects one that is not a URL', () => {
    const base = { STOREFRONT_DATABASE_URL: 'postgresql://u:p@localhost/s', STOREFRONT_JWT_SECRET: SECRET };
    expect(validateEnv({ ...base, STOREFRONT_CORS_ORIGINS: 'http://localhost:8081, http://127.0.0.1:8081' }).STOREFRONT_CORS_ORIGINS).toEqual([
      'http://localhost:8081',
      'http://127.0.0.1:8081',
    ]);
    expect(() => validateEnv({ ...base, STOREFRONT_CORS_ORIGINS: 'localhost' })).toThrow(/STOREFRONT_CORS_ORIGINS/);
  });

  it('lists every problem at once', () => {
    expect(() => validateEnv({ STOREFRONT_DATABASE_URL: 'mysql://x', STOREFRONT_PORT: '0', STOREFRONT_JWT_SECRET: 'short' })).toThrow(
      /STOREFRONT_DATABASE_URL: must be a postgres connection string; STOREFRONT_PORT.*STOREFRONT_JWT_SECRET: must be at least 32/,
    );
  });
});
