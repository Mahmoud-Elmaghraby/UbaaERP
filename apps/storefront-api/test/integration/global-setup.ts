import 'dotenv/config';
import { execSync } from 'node:child_process';
import { ensureStorefrontDatabase } from '../../src/database/public/create-database.command';

/** Creates the storefront database if missing and applies the public-schema (Prisma) migrations. */
export default async function globalSetup(): Promise<void> {
  const url = process.env.STOREFRONT_DATABASE_URL;
  if (!url) throw new Error('STOREFRONT_DATABASE_URL is not set');
  await ensureStorefrontDatabase(url);
  execSync('pnpm exec prisma migrate deploy', { cwd: `${__dirname}/../..`, stdio: 'ignore' });
}
