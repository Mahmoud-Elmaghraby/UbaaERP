import { randomBytes } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import { PrismaClient } from '../../src/database/public/prisma-client';
import { createStorefrontTenantClient, type StorefrontTenantDatabase } from '../../src/database/tenant/kysely-client';
import { provisionStorefrontTenant } from '../../src/database/tenant/provisioning.service';

export interface TestStorefront {
  id: string;
  slug: string;
  schemaName: string;
  db: Kysely<StorefrontTenantDatabase>;
  drop: () => Promise<void>;
}

/** A freshly provisioned storefront client in its own throwaway schema. */
export async function provisionTestStorefront(prisma: PrismaClient): Promise<TestStorefront> {
  const databaseUrl = process.env.STOREFRONT_DATABASE_URL as string;
  const schemaName = `sf_test_${randomBytes(4).toString('hex')}`;
  const slug = schemaName.replace(/_/g, '-');
  const { tenant, migrated } = await provisionStorefrontTenant(prisma, databaseUrl, { slug, name: slug, schemaName, connectorType: 'ubaa' });
  if (!migrated) throw new Error('test storefront failed to migrate');
  const db = createStorefrontTenantClient(databaseUrl, schemaName);
  return {
    id: tenant.id,
    slug,
    schemaName,
    db,
    drop: async () => {
      await sql`DROP SCHEMA IF EXISTS ${sql.id(schemaName)} CASCADE`.execute(db);
      await db.destroy();
      await prisma.storefrontTenant.deleteMany({ where: { schemaName } });
    },
  };
}
