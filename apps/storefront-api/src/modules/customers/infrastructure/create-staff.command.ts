import 'dotenv/config';
import type { Kysely } from 'kysely';
import type { StorefrontTenantDatabase } from '../../../database/tenant/kysely-client';
import { hashSecret } from '../../../shared/auth/secrets';

/**
 * Creates a panel staff account in one client's schema. Our operators run it when a client is set up; a staff
 * management screen can come with the panel later.
 *   pnpm --filter storefront-api db:create-staff <tenant-slug> <email> <name>   (password from STAFF_PASSWORD)
 */
export async function createStaffUser(db: Kysely<StorefrontTenantDatabase>, input: { email: string; name: string; password: string }) {
  if (input.password.length < 10) throw new Error('A staff password needs at least 10 characters.');
  return db
    .insertInto('staff_users')
    .values({ email: input.email.trim().toLowerCase(), name: input.name.trim(), password_hash: await hashSecret(input.password), locked_until: null })
    .returning(['id', 'email'])
    .executeTakeFirstOrThrow();
}

if (require.main === module) {
  void (async () => {
    const [slug, email, name] = process.argv.slice(2);
    const password = process.env.STAFF_PASSWORD;
    const databaseUrl = process.env.STOREFRONT_DATABASE_URL;
    if (!slug || !email || !name || !password || !databaseUrl) {
      console.error('usage: STAFF_PASSWORD=... db:create-staff <tenant-slug> <email> <name>');
      process.exit(1);
    }
    const { PrismaClient } = await import('../../../database/public/prisma-client');
    const { createStorefrontTenantClient } = await import('../../../database/tenant/kysely-client');
    const prisma = new PrismaClient();
    try {
      const tenant = await prisma.storefrontTenant.findUniqueOrThrow({ where: { slug } });
      const db = createStorefrontTenantClient(databaseUrl, tenant.schemaName);
      try {
        const row = await createStaffUser(db, { email, name, password });
        console.log(`[storefront] staff ${row.email} created for ${slug}`);
      } finally {
        await db.destroy();
      }
    } finally {
      await prisma.$disconnect();
    }
  })();
}
