import { validateEnv } from './env';

describe('validateEnv', () => {
  it('accepts a postgres URL and defaults the port', () => {
    expect(validateEnv({ STOREFRONT_DATABASE_URL: 'postgresql://u:p@localhost:5434/storefront' })).toEqual({
      STOREFRONT_DATABASE_URL: 'postgresql://u:p@localhost:5434/storefront',
      STOREFRONT_PORT: 3100,
    });
  });

  it('lists every problem at once', () => {
    expect(() => validateEnv({ STOREFRONT_DATABASE_URL: 'mysql://x', STOREFRONT_PORT: '0' })).toThrow(
      /STOREFRONT_DATABASE_URL: must be a postgres connection string; STOREFRONT_PORT/,
    );
  });
});
