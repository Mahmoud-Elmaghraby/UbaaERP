import { sql } from 'kysely';
import type { TenantMigration } from '../migration.types';

/**
 * Integration API, step 2 (docs/product/storefront-phase1-plan.md §4.4–4.5).
 *
 *  - sales_orders.source ('manual' | 'storefront'), external_ref (the storefront's order number) and
 *    external_key (the caller's Idempotency-Key). Both unique per source: a repeated POST with the same key
 *    returns the first order, and one storefront order can never become two sales orders.
 *  - webhook_subscriptions: where order status changes are posted; the signing secret is encrypted
 *    (shared/crypto). event_types empty = every type.
 *  - webhook_deliveries: one row per (subscription, outbox event), written by the outbox listener inside the
 *    dispatcher's run — the listener never calls HTTP, so a dead URL cannot make the outbox retry Accounting.
 *    A separate sender posts them with back-off; webhook_delivery_attempts keeps every try.
 */
const migration: TenantMigration = {
  name: '0171_storefront_orders_webhooks',
  async up(db) {
    await sql`
      ALTER TABLE sales_orders
        ADD COLUMN source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'storefront')),
        ADD COLUMN external_ref TEXT,
        ADD COLUMN external_key TEXT
    `.execute(db);
    await sql`CREATE UNIQUE INDEX sales_orders_source_external_ref ON sales_orders (source, external_ref) WHERE external_ref IS NOT NULL`.execute(db);
    await sql`CREATE UNIQUE INDEX sales_orders_source_external_key ON sales_orders (source, external_key) WHERE external_key IS NOT NULL`.execute(db);

    await sql`
      CREATE TABLE webhook_subscriptions (
        id UUID PRIMARY KEY,
        url TEXT NOT NULL CHECK (url ~ '^https?://'),
        secret_encrypted TEXT NOT NULL,
        event_types TEXT[] NOT NULL DEFAULT '{}',
        is_active BOOLEAN NOT NULL DEFAULT true,
        created_by UUID REFERENCES users (id),
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `.execute(db);

    await sql`
      CREATE TABLE webhook_deliveries (
        id UUID PRIMARY KEY,
        subscription_id UUID NOT NULL REFERENCES webhook_subscriptions (id) ON DELETE CASCADE,
        outbox_event_id UUID NOT NULL,
        event_type TEXT NOT NULL,
        payload JSONB NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'failed')),
        attempts INT NOT NULL DEFAULT 0,
        next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        locked_until TIMESTAMPTZ,
        last_error TEXT,
        last_status_code INT,
        delivered_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE (subscription_id, outbox_event_id)
      )
    `.execute(db);
    await sql`CREATE INDEX webhook_deliveries_due ON webhook_deliveries (next_attempt_at) WHERE status = 'pending'`.execute(db);

    await sql`
      CREATE TABLE webhook_delivery_attempts (
        id UUID PRIMARY KEY,
        delivery_id UUID NOT NULL REFERENCES webhook_deliveries (id) ON DELETE CASCADE,
        attempted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        status_code INT,
        error TEXT,
        duration_ms INT NOT NULL
      )
    `.execute(db);
    await sql`CREATE INDEX webhook_delivery_attempts_delivery ON webhook_delivery_attempts (delivery_id, attempted_at)`.execute(db);
  },
};

export default migration;
