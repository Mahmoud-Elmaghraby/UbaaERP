import { validateEnv } from './env';

/** The validated environment as an injectable value (validated once, at module creation). */
export const STOREFRONT_ENV = Symbol('STOREFRONT_ENV');
export const storefrontEnvProvider = { provide: STOREFRONT_ENV, useFactory: () => validateEnv(process.env) };
