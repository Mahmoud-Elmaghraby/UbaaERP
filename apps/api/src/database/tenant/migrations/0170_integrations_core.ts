import { sql } from 'kysely';
import type { TenantMigration } from '../migration.types';
import { OWNER_ROLE_ID } from '../well-known-ids';

/**
 * Integration API, step 1 (docs/product/storefront-phase1-plan.md §4.1–4.2): the keys an outside system (the
 * client's ordering app backend) uses to call /integration/v1.
 *
 *  - integration_api_keys: only a SHA-256 of the secret is kept (the key is shown once at creation). The key
 *    itself is `ubk_<tenantId>_<keyId>_<secret>`, so a request names its own tenant and key row: no lookup table
 *    in `public`, no scan of every schema. Revoking takes effect at once.
 *  - Permission settings.integrations.manage, granted to the Owner role.
 *  - The 'storefront' module starts switched OFF for every tenant (Settings › Modules turns it on).
 */
const migration: TenantMigration = {
  name: '0170_integrations_core',
  async up(db) {
    await sql`
      CREATE TABLE integration_api_keys (
        id UUID PRIMARY KEY,
        name TEXT NOT NULL,
        key_prefix TEXT NOT NULL,
        key_hash TEXT NOT NULL,
        scopes TEXT[] NOT NULL CHECK (cardinality(scopes) > 0),
        created_by UUID REFERENCES users (id),
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        last_used_at TIMESTAMPTZ,
        revoked_at TIMESTAMPTZ,
        revoked_by UUID REFERENCES users (id)
      )
    `.execute(db);

    await sql`
      INSERT INTO permissions (id, key, description)
      VALUES (gen_random_uuid(), 'settings.integrations.manage', 'Manage integration API keys and webhooks (ordering app)')
      ON CONFLICT (key) DO NOTHING
    `.execute(db);
    await sql`
      INSERT INTO role_permissions (role_id, permission_id)
      SELECT ${OWNER_ROLE_ID}::uuid, p.id FROM permissions p
      WHERE p.key = 'settings.integrations.manage' AND EXISTS (SELECT 1 FROM roles WHERE id = ${OWNER_ROLE_ID}::uuid)
      ON CONFLICT DO NOTHING
    `.execute(db);

    await sql`
      INSERT INTO tenant_feature_toggles (feature_key, enabled, updated_at)
      VALUES ('storefront', false, now())
      ON CONFLICT (feature_key) DO NOTHING
    `.execute(db);
  },
};

export default migration;
