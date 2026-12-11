import { Kysely, PostgresDialect } from 'kysely';
import { Pool, types, type CustomTypesConfig } from 'pg';

/**
 * One storefront client's own Postgres schema (docs/product/storefront-phase1-plan.md §2.2), reached through
 * `search_path` — the same schema-per-tenant isolation as the ERP (CLAUDE.md §2.3). Table types grow with each
 * migration in ./migrations.
 */
export interface SchemaMigrationsTable {
  id: string;
  migration_file: string;
  applied_at: Date;
}

export interface StorefrontTenantDatabase {
  schema_migrations: SchemaMigrationsTable;
}

const SCHEMA_NAME_PATTERN = /^[a-z][a-z0-9_]{0,62}$/;

export function assertValidSchemaName(schemaName: string): void {
  if (!SCHEMA_NAME_PATTERN.test(schemaName)) {
    throw new Error(
      `Invalid storefront schema name "${schemaName}": lowercase, starting with a letter, letters/digits/underscores only.`,
    );
  }
}

/** DATE stays the 'YYYY-MM-DD' text Postgres sent (see apps/api's kysely-client for why); TIMESTAMPTZ stays a Date. */
const PG_TYPES: CustomTypesConfig = {
  getTypeParser: ((oid: number, format?: 'text' | 'binary') =>
    oid === types.builtins.DATE ? (value: string) => value : types.getTypeParser(oid, format)) as CustomTypesConfig['getTypeParser'],
};

export function createStorefrontTenantClient(connectionString: string, schemaName: string): Kysely<StorefrontTenantDatabase> {
  assertValidSchemaName(schemaName);
  const pool = new Pool({ connectionString, options: `-c search_path="${schemaName}"`, types: PG_TYPES });
  // An idle connection that drops would otherwise be an uncaught 'error' and end the process.
  pool.on('error', (err) => console.warn(`[db] idle connection error (${schemaName}): ${err.message}`));
  return new Kysely<StorefrontTenantDatabase>({ dialect: new PostgresDialect({ pool }) });
}
