import type { Kysely } from 'kysely';
import type { StorefrontTenantDatabase } from './kysely-client';

/** Every file in ./migrations default-exports one of these; applied in filename order. */
export interface StorefrontTenantMigration {
  name: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a migration runs before its own table types exist
  up: (db: Kysely<any>) => Promise<void>;
}

export type MigrationDb = Kysely<StorefrontTenantDatabase>;
