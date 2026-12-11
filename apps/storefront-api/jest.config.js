/**
 * Same layout as apps/api/jest.config.js (see its comment for the kysely ESM transform and the pnpm-safe ignore
 * pattern): unit = src/**\/*.spec.ts, no database; integration = test/integration against the real local Postgres.
 */
const transform = { '^.+\\.[tj]sx?$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.spec.json' }] };
const transformIgnorePatterns = ['node_modules/(?!(?:.*/)?kysely/)'];

/** @type {import('jest').Config} */
module.exports = {
  maxWorkers: 2,
  projects: [
    {
      displayName: 'unit',
      testEnvironment: 'node',
      rootDir: __dirname,
      testMatch: ['<rootDir>/src/**/*.spec.ts'],
      transform,
      transformIgnorePatterns,
    },
    {
      displayName: 'integration',
      testEnvironment: 'node',
      rootDir: __dirname,
      testMatch: ['<rootDir>/test/integration/**/*.int-spec.ts'],
      transform,
      transformIgnorePatterns,
      setupFiles: ['<rootDir>/test/support/load-env.ts'],
      globalSetup: '<rootDir>/test/integration/global-setup.ts',
      testTimeout: 30000,
    },
  ],
};
