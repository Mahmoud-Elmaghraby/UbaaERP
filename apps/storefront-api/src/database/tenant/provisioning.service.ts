import 'dotenv/config';
import { Client } from 'pg';
import type { PrismaClient } from '../public/prisma-client';
import { assertValidSchemaName } from './kysely-client';
import { applyPendingMigrations } from './migration-runner.service';

/**
 * Adds a storefront client: the `sf_tenants` row first (so the unique schema name is enforced at once), then an
 * empty schema, then every migration from scratch through the runner's own code path (CLAUDE.md §3). A failure
 * leaves the row and a recorded migration failure; the next `db:migrate` finishes it.
 */
export interface ProvisionStorefrontInput {
  slug: string;
  name: string;
  schemaName: string;
  connectorType: 'ubaa';
}

export async function provisionStorefrontTenant(prisma: PrismaClient, databaseUrl: string, input: ProvisionStorefrontInput) {
  assertValidSchemaName(input.schemaName);
  if (!/^[a-z][a-z0-9-]{1,40}$/.test(input.slug)) throw new Error(`Invalid slug "${input.slug}".`);

  const tenant = await prisma.storefrontTenant.create({
    data: { slug: input.slug, name: input.name, schemaName: input.schemaName, connectorType: input.connectorType },
  });

  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query(`CREATE SCHEMA IF NOT EXISTS "${input.schemaName}"`);
  } finally {
    await client.end();
  }

  const result = await applyPendingMigrations(tenant, databaseUrl, prisma);
  return { tenant, migrated: result.success };
}

if (require.main === module) {
  void (async () => {
    const [slug, name, schemaName] = process.argv.slice(2);
    const databaseUrl = process.env.STOREFRONT_DATABASE_URL;
    if (!slug || !name || !schemaName || !databaseUrl) {
      console.error('usage: db:provision <slug> <name> <schema_name>   (STOREFRONT_DATABASE_URL must be set)');
      process.exit(1);
    }
    const { PrismaClient } = await import('../public/prisma-client');
    const prisma = new PrismaClient();
    try {
      const { tenant, migrated } = await provisionStorefrontTenant(prisma, databaseUrl, { slug, name, schemaName, connectorType: 'ubaa' });
      console.log(`[storefront-provision] ${tenant.slug} -> ${tenant.schemaName}: ${migrated ? 'ready' : 'migration failed (see sf_migration_failures)'}`);
    } finally {
      await prisma.$disconnect();
    }
  })();
}
