import { randomBytes } from 'node:crypto';
import { sql } from 'kysely';
import { PrismaClient } from '../../src/database/public/prisma-client';
import { createStorefrontTenantClient } from '../../src/database/tenant/kysely-client';
import { applyPendingMigrations } from '../../src/database/tenant/migration-runner.service';
import type { StorefrontTenantMigration } from '../../src/database/tenant/migration.types';
import { provisionStorefrontTenant } from '../../src/database/tenant/provisioning.service';

const databaseUrl = process.env.STOREFRONT_DATABASE_URL as string;
const prisma = new PrismaClient();
const created: string[] = [];

const ddl = (name: string, statement: string): StorefrontTenantMigration => ({
  name,
  up: async (db) => {
    await sql.raw(statement).execute(db);
  },
});

function uniqueSchema(): string {
  const schema = `sf_test_${randomBytes(4).toString('hex')}`;
  created.push(schema);
  return schema;
}

afterAll(async () => {
  const db = createStorefrontTenantClient(databaseUrl, 'public');
  for (const schema of created) await sql`DROP SCHEMA IF EXISTS ${sql.id(schema)} CASCADE`.execute(db);
  await db.destroy();
  await prisma.storefrontMigrationFailure.deleteMany({ where: { tenant: { schemaName: { in: created } } } });
  await prisma.storefrontTenant.deleteMany({ where: { schemaName: { in: created } } });
  await prisma.$disconnect();
});

describe('storefront tenant provisioning and migrations', () => {
  it('creates the schema and applies every migration through the runner', async () => {
    const schemaName = uniqueSchema();
    const { tenant, migrated } = await provisionStorefrontTenant(prisma, databaseUrl, {
      slug: schemaName.replace(/_/g, '-'),
      name: 'Test client',
      schemaName,
      connectorType: 'ubaa',
    });
    expect(migrated).toBe(true);
    expect(tenant.status).toBe('active');

    const db = createStorefrontTenantClient(databaseUrl, schemaName);
    try {
      const rows = await db.selectFrom('schema_migrations').select('migration_file').execute();
      expect(rows.map((r) => r.migration_file)).toContain('0001_storefront_core.ts');
    } finally {
      await db.destroy();
    }
  });

  it('records a failing migration, keeps what applied before it, and resumes on the next run', async () => {
    const schemaName = uniqueSchema();
    const { tenant } = await provisionStorefrontTenant(prisma, databaseUrl, {
      slug: schemaName.replace(/_/g, '-'),
      name: 'Test client',
      schemaName,
      connectorType: 'ubaa',
    });
    const ok = ddl('9001_ok.ts', 'CREATE TABLE t_ok (id INT)');
    const bad = ddl('9002_bad.ts', 'CREATE TABLE t_bad (id NOPE)');
    const fixed = ddl('9002_bad.ts', 'CREATE TABLE t_bad (id INT)');

    const first = await applyPendingMigrations(tenant, databaseUrl, prisma, [ok, bad]);
    expect(first).toEqual({ success: false, applied: ['9001_ok.ts'] });
    const failures = await prisma.storefrontMigrationFailure.findMany({ where: { tenantId: tenant.id } });
    expect(failures.map((f) => f.migrationFile)).toEqual(['9002_bad.ts']);

    const second = await applyPendingMigrations(tenant, databaseUrl, prisma, [ok, fixed]);
    expect(second).toEqual({ success: true, applied: ['9002_bad.ts'] });
  });

  it('refuses an unsafe schema name before touching anything', async () => {
    await expect(
      provisionStorefrontTenant(prisma, databaseUrl, { slug: 'x-bad', name: 'x', schemaName: 'Bad"; DROP', connectorType: 'ubaa' }),
    ).rejects.toThrow(/Invalid storefront schema name/);
  });
});
