import { sql } from 'kysely';
import type { StorefrontTenantMigration } from '../migration.types';

/**
 * The storefront core for one client (docs/product/storefront-phase1-plan.md §2.2).
 *
 * - catalog_* / price_cache / branches: a cached copy of the source system (Ubaa through its connector), keyed by
 *   the source's ids, so the app stays fast and works while the source is down. Sync owns these rows.
 * - item_overrides: owned by the client's staff in the panel; a sync never writes it.
 * - customers / customer_sessions: the end customers' own auth realm, never ERP users. Owner 2026-12-11: an account
 *   comes from a staff invite or from a self sign-up that staff approve and link; it is active only once linked to a
 *   source customer and a branch (CHECK below).
 * - orders: money as integer minor units + currency (Money VO in the domain, CLAUDE.md §2.5). One order per
 *   (customer, idempotency key). push_state drives the polling worker that places the order in the source.
 * - order_status_history, webhook_inbox (deduplicated on the source's event id), sync_runs.
 *
 * Room left for the café vertical (1b): option groups, delivery zones, branch hours, fulfilment and address on
 * orders — each a later, additive migration.
 */
const migration: StorefrontTenantMigration = {
  name: '0001_storefront_core.ts',
  async up(db) {
    await sql`
      CREATE TABLE branches (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        source_id TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        active BOOLEAN NOT NULL DEFAULT TRUE,
        synced_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );

      CREATE TABLE catalog_categories (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        source_id TEXT NOT NULL UNIQUE,
        parent_source_id TEXT,
        name TEXT NOT NULL,
        sort INTEGER NOT NULL DEFAULT 0,
        active BOOLEAN NOT NULL DEFAULT TRUE,
        synced_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );

      CREATE TABLE catalog_items (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        source_id TEXT NOT NULL UNIQUE,
        category_source_id TEXT,
        name TEXT NOT NULL,
        description TEXT,
        image_url TEXT,
        active BOOLEAN NOT NULL DEFAULT TRUE,
        source_updated_at TIMESTAMPTZ,
        synced_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );

      CREATE TABLE catalog_variants (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        item_id UUID NOT NULL REFERENCES catalog_items(id) ON DELETE CASCADE,
        source_id TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        sku TEXT,
        barcode TEXT,
        attributes JSONB NOT NULL DEFAULT '{}'::jsonb,
        active BOOLEAN NOT NULL DEFAULT TRUE,
        synced_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX catalog_variants_item_idx ON catalog_variants (item_id);

      -- Sellable units per item (piece / box / carton). source_unit_id NULL = the item's base unit.
      CREATE TABLE catalog_units (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        item_id UUID NOT NULL REFERENCES catalog_items(id) ON DELETE CASCADE,
        source_unit_id TEXT,
        name TEXT NOT NULL,
        factor NUMERIC(18, 6) NOT NULL CHECK (factor > 0),
        is_default BOOLEAN NOT NULL DEFAULT FALSE,
        synced_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE UNIQUE INDEX catalog_units_item_unit_uq ON catalog_units (item_id, COALESCE(source_unit_id, ''));

      CREATE TABLE item_overrides (
        item_id UUID PRIMARY KEY REFERENCES catalog_items(id) ON DELETE CASCADE,
        hidden BOOLEAN NOT NULL DEFAULT FALSE,
        featured BOOLEAN NOT NULL DEFAULT FALSE,
        sort INTEGER,
        description TEXT,
        image_url TEXT,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );

      -- Prices per (price list, variant, unit). price_list_ref '__default__' = the source's own default prices.
      CREATE TABLE price_cache (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        price_list_ref TEXT NOT NULL,
        variant_id UUID NOT NULL REFERENCES catalog_variants(id) ON DELETE CASCADE,
        source_unit_id TEXT,
        amount_minor BIGINT NOT NULL CHECK (amount_minor >= 0),
        currency CHAR(3) NOT NULL,
        synced_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE UNIQUE INDEX price_cache_uq ON price_cache (price_list_ref, variant_id, COALESCE(source_unit_id, ''));

      CREATE TABLE customers (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        phone TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        shop_name TEXT,
        origin TEXT NOT NULL CHECK (origin IN ('invite', 'signup')),
        status TEXT NOT NULL CHECK (status IN ('invited', 'pending_approval', 'active', 'rejected', 'disabled')),
        source_customer_id TEXT,
        price_list_ref TEXT,
        default_branch_id UUID REFERENCES branches(id),
        password_hash TEXT,
        invite_code_hash TEXT,
        invite_expires_at TIMESTAMPTZ,
        approved_by TEXT,
        approved_at TIMESTAMPTZ,
        rejected_reason TEXT,
        failed_logins INTEGER NOT NULL DEFAULT 0,
        locked_until TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        -- Never active without the link to a source customer and a branch: nobody sees prices or orders unlinked.
        CONSTRAINT customers_active_is_linked CHECK (
          status <> 'active' OR (source_customer_id IS NOT NULL AND default_branch_id IS NOT NULL AND password_hash IS NOT NULL)
        )
      );
      -- One app account per source customer.
      CREATE UNIQUE INDEX customers_source_customer_uq ON customers (source_customer_id) WHERE source_customer_id IS NOT NULL;
      CREATE INDEX customers_status_idx ON customers (status);

      CREATE TABLE customer_sessions (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        customer_id UUID NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        device_id TEXT NOT NULL,
        refresh_hash TEXT NOT NULL UNIQUE,
        push_token TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        expires_at TIMESTAMPTZ NOT NULL,
        revoked_at TIMESTAMPTZ
      );
      CREATE INDEX customer_sessions_customer_idx ON customer_sessions (customer_id) WHERE revoked_at IS NULL;

      CREATE SEQUENCE order_number_seq;

      CREATE TABLE orders (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        number TEXT NOT NULL UNIQUE,
        customer_id UUID NOT NULL REFERENCES customers(id),
        branch_id UUID NOT NULL REFERENCES branches(id),
        idempotency_key TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN (
          'submitted', 'received', 'accepted', 'partially_delivered', 'delivered', 'invoiced', 'cancelled', 'rejected'
        )),
        total_minor BIGINT NOT NULL CHECK (total_minor >= 0),
        currency CHAR(3) NOT NULL,
        notes TEXT,
        source_order_id TEXT UNIQUE,
        source_order_number TEXT,
        push_state TEXT NOT NULL DEFAULT 'pending' CHECK (push_state IN ('pending', 'sent', 'failed')),
        push_attempts INTEGER NOT NULL DEFAULT 0,
        next_push_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        last_push_error TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT orders_idempotency_uq UNIQUE (customer_id, idempotency_key)
      );
      CREATE INDEX orders_customer_idx ON orders (customer_id, created_at DESC);
      CREATE INDEX orders_push_due_idx ON orders (next_push_at) WHERE push_state = 'pending';

      CREATE TABLE order_lines (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        line_no INTEGER NOT NULL,
        item_id UUID NOT NULL REFERENCES catalog_items(id),
        variant_id UUID NOT NULL REFERENCES catalog_variants(id),
        unit_id UUID NOT NULL REFERENCES catalog_units(id),
        -- Snapshots: what the customer saw, even if the catalogue changes later.
        item_name TEXT NOT NULL,
        unit_name TEXT NOT NULL,
        quantity INTEGER NOT NULL CHECK (quantity > 0),
        unit_price_minor BIGINT NOT NULL CHECK (unit_price_minor >= 0),
        line_total_minor BIGINT NOT NULL CHECK (line_total_minor >= 0),
        note TEXT,
        CONSTRAINT order_lines_no_uq UNIQUE (order_id, line_no)
      );

      CREATE TABLE order_status_history (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        from_status TEXT,
        to_status TEXT NOT NULL,
        origin TEXT NOT NULL CHECK (origin IN ('customer', 'source', 'staff', 'system')),
        note TEXT,
        at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX order_status_history_order_idx ON order_status_history (order_id, at);

      CREATE TABLE webhook_inbox (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        event_id TEXT NOT NULL UNIQUE,
        type TEXT NOT NULL,
        payload JSONB NOT NULL,
        received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        processed_at TIMESTAMPTZ,
        error TEXT
      );

      CREATE TABLE sync_runs (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        kind TEXT NOT NULL CHECK (kind IN ('catalog', 'prices', 'branches')),
        started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        finished_at TIMESTAMPTZ,
        counts JSONB,
        error TEXT
      );
    `.execute(db);
  },
};

export default migration;
