import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { PrismaClient, StorefrontTenant } from '../public/prisma-client';
import { createStorefrontTenantClient } from './kysely-client';
import { loadStorefrontMigrations } from './load-migrations';
import type { StorefrontTenantMigration } from './migration.types';

/**
 * Storefront tenant migration runner — the ERP's runner rules (CLAUDE.md §3) applied to the storefront's own clients:
 * pending files are applied in order to each client's schema and tracked in its `schema_migrations`; one client's
 * failure is recorded in `sf_migration_failures` and the batch goes on to the next client.
 * `applyPendingMigrations` is shared with provisioning (same code path, no template schema).
 */
type TenantRef = Pick<StorefrontTenant, 'id' | 'schemaName'>;

export async function applyPendingMigrations(
  tenant: TenantRef,
  databaseUrl: string,
  prisma: PrismaClient,
  migrations: StorefrontTenantMigration[] = loadStorefrontMigrations(),
): Promise<{ success: boolean; applied: string[] }> {
  const db = createStorefrontTenantClient(databaseUrl, tenant.schemaName);
  const applied: string[] = [];
  try {
    await sql`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id TEXT PRIMARY KEY,
        migration_file TEXT NOT NULL UNIQUE,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `.execute(db);
    const done = new Set((await db.selectFrom('schema_migrations').select('migration_file').execute()).map((r) => r.migration_file));

    for (const migration of migrations.filter((m) => !done.has(m.name))) {
      try {
        // Each file and its tracking row commit together, so a crash never leaves a half-recorded migration.
        await db.transaction().execute(async (trx) => {
          await migration.up(trx);
          await trx
            .insertInto('schema_migrations')
            .values({ id: randomUUID(), migration_file: migration.name, applied_at: new Date() })
            .execute();
        });
        applied.push(migration.name);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error(`[storefront-migrations] "${tenant.schemaName}" failed "${migration.name}": ${message}`);
        await prisma.storefrontMigrationFailure.create({
          data: { tenantId: tenant.id, migrationFile: migration.name, error: message },
        });
        return { success: false, applied };
      }
    }
    return { success: true, applied };
  } finally {
    await db.destroy();
  }
}

export async function runStorefrontMigrations(prisma: PrismaClient, databaseUrl: string): Promise<void> {
  const tenants = await prisma.storefrontTenant.findMany();
  for (const tenant of tenants) {
    try {
      const result = await applyPendingMigrations(tenant, databaseUrl, prisma);
      if (result.success) console.log(`[storefront-migrations] "${tenant.schemaName}" up to date (+${result.applied.length})`);
    } catch (err) {
      // A connection error for one client must not stop the others.
      console.error(`[storefront-migrations] unexpected error for "${tenant.schemaName}":`, err);
    }
  }
}

if (require.main === module) {
  void (async () => {
    const { PrismaClient } = await import('../public/prisma-client');
    const databaseUrl = process.env.STOREFRONT_DATABASE_URL;
    if (!databaseUrl) {
      console.error('[storefront-migrations] STOREFRONT_DATABASE_URL is not set.');
      process.exit(1);
    }
    const prisma = new PrismaClient();
    try {
      await runStorefrontMigrations(prisma, databaseUrl);
    } finally {
      await prisma.$disconnect();
    }
  })();
}
