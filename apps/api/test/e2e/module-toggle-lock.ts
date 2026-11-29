import { Client } from 'pg';
import type { Kysely } from 'kysely';
import type { TenantDatabase } from '../../src/database/tenant/kysely-client';
import { mustGetTestDatabaseUrl } from '../support/test-tenant';

/** Any number, shared by every e2e file that switches tenant modules. */
const MODULE_TOGGLE_LOCK = 72_7301;
/** Waiting for the other files' tests can take a while; the test itself keeps its own timeout. */
const LOCK_WAIT_MS = 600_000;

/**
 * E2E files share one tenant and run in parallel. A test that turns purchase modules on / off (purchase orders,
 * goods receipts) would change them under another file's test that needs them as they are (gaps #71–#73). Call this
 * once in such a file: each test then runs holding a Postgres advisory lock (its own connection, so the app's pools
 * are untouched), and afterwards the toggles it changed are removed — the tenant's defaults again — before the next
 * test anywhere takes the lock. Tests in other files that don't touch modules are not slowed down.
 */
export function serializeModuleToggles(db: () => Kysely<TenantDatabase>, keys: readonly string[]): void {
  let client: Client;

  beforeAll(async () => {
    client = new Client({ connectionString: mustGetTestDatabaseUrl() });
    await client.connect();
  });

  beforeEach(async () => {
    await client.query('SELECT pg_advisory_lock($1)', [MODULE_TOGGLE_LOCK]);
  }, LOCK_WAIT_MS);

  afterEach(async () => {
    try {
      await db().deleteFrom('tenant_feature_toggles').where('feature_key', 'in', [...keys]).execute();
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [MODULE_TOGGLE_LOCK]);
    }
  });

  afterAll(async () => {
    await client.end();
  });
}
