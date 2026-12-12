import { sql } from 'kysely';
import type { TenantMigration } from '../migration.types';

/**
 * Storefront minimum order (2026-12-12, tier A2 of the storefront app).
 *  - customers.minimum_order_amount: the smallest order this customer may place from the storefront app, in minor
 *    units of his default currency; NULL = the shop's default ('sales.storefrontMinimumOrder', app_settings, company
 *    currency only). Staff orders inside Ubaa are never checked against it.
 */
const migration: TenantMigration = {
  name: '0172_customer_minimum_order',
  async up(db) {
    await sql`
      ALTER TABLE customers
      ADD COLUMN minimum_order_amount BIGINT CHECK (minimum_order_amount IS NULL OR minimum_order_amount >= 0)
    `.execute(db);
  },
};

export default migration;
