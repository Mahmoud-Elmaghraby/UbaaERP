// Dev / CI helper: creates the storefront database named in STOREFRONT_DATABASE_URL on that server if it is missing.
// The ERP's database is never touched; the storefront keeps its own (docs/product/storefront-phase1-plan.md §2).
import 'dotenv/config';
import { Client } from 'pg';

export async function ensureStorefrontDatabase(databaseUrl: string): Promise<boolean> {
  const url = new URL(databaseUrl);
  const name = url.pathname.replace(/^\//, '');
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(name)) throw new Error(`Invalid storefront database name "${name}".`);
  url.pathname = '/postgres';
  url.search = '';
  const client = new Client({ connectionString: url.toString() });
  await client.connect();
  try {
    const found = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
    if (found.rowCount) return false;
    await client.query(`CREATE DATABASE "${name}"`);
    return true;
  } finally {
    await client.end();
  }
}

if (require.main === module) {
  const databaseUrl = process.env.STOREFRONT_DATABASE_URL;
  if (!databaseUrl) {
    console.error('[storefront db:create] STOREFRONT_DATABASE_URL is not set.');
    process.exit(1);
  }
  ensureStorefrontDatabase(databaseUrl)
    .then((created) => console.log(created ? '[storefront db:create] created' : '[storefront db:create] already exists'))
    .catch((err) => {
      console.error('[storefront db:create] failed:', err);
      process.exitCode = 1;
    });
}
