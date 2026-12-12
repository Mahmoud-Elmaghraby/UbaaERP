import { sql } from 'kysely';
import type { StorefrontTenantMigration } from '../migration.types';

/**
 * Favourites (tier A5): kept on the server, so they follow the customer to every phone they sign in on. One row per
 * (customer, sellable variant). A variant the source later stops selling keeps its row; the app only shows the ones
 * still in the customer's catalogue.
 */
const migration: StorefrontTenantMigration = {
  name: '0004_customer_favourites.ts',
  async up(db) {
    await sql`
      CREATE TABLE customer_favourites (
        customer_id UUID NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        variant_id UUID NOT NULL REFERENCES catalog_variants(id) ON DELETE CASCADE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (customer_id, variant_id)
      );
    `.execute(db);
  },
};

export default migration;
