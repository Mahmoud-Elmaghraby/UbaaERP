import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { StorefrontTenantMigration } from './migration.types';

const MIGRATIONS_DIR = join(__dirname, 'migrations');

/** The tenant migration files, sorted by filename (.ts under ts-node/jest, .js once built). */
export function loadStorefrontMigrations(): StorefrontTenantMigration[] {
  let files: string[];
  try {
    files = readdirSync(MIGRATIONS_DIR).filter((f) => /\.(ts|js)$/.test(f) && !f.endsWith('.d.ts') && !f.includes('.spec.'));
  } catch {
    return [];
  }
  return files.sort().map((file) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require(join(MIGRATIONS_DIR, file));
    return (mod.default ?? mod) as StorefrontTenantMigration;
  });
}
