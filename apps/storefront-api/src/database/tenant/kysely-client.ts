import { Kysely, PostgresDialect, type Generated } from 'kysely';
import { Pool, types, type CustomTypesConfig } from 'pg';

/**
 * One storefront client's own Postgres schema (docs/product/storefront-phase1-plan.md §2.2), reached through
 * `search_path` — the same schema-per-tenant isolation as the ERP (CLAUDE.md §2.3). Table types grow with each
 * migration in ./migrations.
 */
export interface SchemaMigrationsTable {
  id: string;
  migration_file: string;
  applied_at: Date;
}

// ---- 0001_storefront_core ----
// BIGINT columns come back from pg as strings (never a JS float for money); NUMERIC too.

export interface BranchesTable {
  id: Generated<string>;
  source_id: string;
  name: string;
  active: Generated<boolean>;
  synced_at: Generated<Date>;
}

export interface CatalogCategoriesTable {
  id: Generated<string>;
  source_id: string;
  parent_source_id: string | null;
  name: string;
  sort: Generated<number>;
  active: Generated<boolean>;
  synced_at: Generated<Date>;
}

export interface CatalogItemsTable {
  id: Generated<string>;
  source_id: string;
  category_source_id: string | null;
  name: string;
  description: string | null;
  image_url: string | null;
  active: Generated<boolean>;
  source_updated_at: Date | null;
  synced_at: Generated<Date>;
}

export interface CatalogVariantsTable {
  id: Generated<string>;
  item_id: string;
  source_id: string;
  name: string;
  sku: string | null;
  barcode: string | null;
  attributes: Generated<Record<string, string>>;
  active: Generated<boolean>;
  synced_at: Generated<Date>;
}

export interface CatalogUnitsTable {
  id: Generated<string>;
  item_id: string;
  source_unit_id: string | null;
  name: string;
  factor: string;
  is_default: Generated<boolean>;
  synced_at: Generated<Date>;
  /** 0003 */
  active: Generated<boolean>;
}

export interface ItemOverridesTable {
  item_id: string;
  hidden: Generated<boolean>;
  featured: Generated<boolean>;
  sort: number | null;
  description: string | null;
  image_url: string | null;
  updated_at: Generated<Date>;
}

export const DEFAULT_PRICE_LIST_REF = '__default__';

export interface PriceCacheTable {
  id: Generated<string>;
  price_list_ref: string;
  variant_id: string;
  source_unit_id: string | null;
  amount_minor: string;
  currency: string;
  synced_at: Generated<Date>;
}

export interface CustomersTable {
  id: Generated<string>;
  phone: string;
  name: string;
  shop_name: string | null;
  origin: 'invite' | 'signup';
  /** 'deleted' (0006): the customer deleted the account; sign-in data wiped, never shown to staff. */
  status: 'invited' | 'pending_approval' | 'active' | 'rejected' | 'disabled' | 'deleted';
  source_customer_id: string | null;
  price_list_ref: string | null;
  default_branch_id: string | null;
  password_hash: string | null;
  invite_code_hash: string | null;
  invite_expires_at: Date | null;
  approved_by: string | null;
  approved_at: Date | null;
  rejected_reason: string | null;
  failed_logins: Generated<number>;
  locked_until: Date | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  /** 0006 */
  deleted_at: Generated<Date | null>;
  /** 0006: a staff-issued one-time password-reset code (bcrypt), and when it stops working. */
  reset_code_hash: Generated<string | null>;
  reset_expires_at: Generated<Date | null>;
}

/** 0006: the shop's contact details and privacy policy, one row (id = 1). */
export interface ShopProfileTable {
  id: Generated<number>;
  display_name: string | null;
  phone: string | null;
  whatsapp: string | null;
  address: string | null;
  privacy_policy: string | null;
  updated_at: Generated<Date>;
}

export interface CustomerSessionsTable {
  id: Generated<string>;
  customer_id: string;
  device_id: string;
  refresh_hash: string;
  push_token: string | null;
  created_at: Generated<Date>;
  last_seen_at: Generated<Date>;
  expires_at: Date;
  revoked_at: Date | null;
  /** 0002: the hash this session's last rotation replaced (replay detection). */
  previous_refresh_hash: string | null;
}

export type OrderStatus =
  | 'submitted'
  | 'received'
  | 'accepted'
  | 'partially_delivered'
  | 'delivered'
  | 'invoiced'
  | 'cancelled'
  | 'rejected';

export interface OrdersTable {
  id: Generated<string>;
  number: string;
  customer_id: string;
  branch_id: string;
  idempotency_key: string;
  status: OrderStatus;
  total_minor: string;
  currency: string;
  notes: string | null;
  source_order_id: string | null;
  source_order_number: string | null;
  push_state: Generated<'pending' | 'sent' | 'failed'>;
  push_attempts: Generated<number>;
  next_push_at: Generated<Date>;
  last_push_error: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface OrderLinesTable {
  id: Generated<string>;
  order_id: string;
  line_no: number;
  item_id: string;
  variant_id: string;
  unit_id: string;
  item_name: string;
  unit_name: string;
  quantity: number;
  unit_price_minor: string;
  line_total_minor: string;
  note: string | null;
}

export interface OrderStatusHistoryTable {
  id: Generated<string>;
  order_id: string;
  from_status: OrderStatus | null;
  to_status: OrderStatus;
  origin: 'customer' | 'source' | 'staff' | 'system';
  note: string | null;
  at: Generated<Date>;
}

export interface WebhookInboxTable {
  id: Generated<string>;
  event_id: string;
  type: string;
  payload: unknown;
  received_at: Generated<Date>;
  processed_at: Date | null;
  error: string | null;
}

export interface SyncRunsTable {
  id: Generated<string>;
  kind: 'catalog' | 'prices' | 'branches';
  started_at: Generated<Date>;
  finished_at: Date | null;
  counts: unknown;
  error: string | null;
}

// ---- 0002_staff_and_session_rotation ----

export interface StaffUsersTable {
  id: Generated<string>;
  email: string;
  name: string;
  password_hash: string;
  active: Generated<boolean>;
  failed_logins: Generated<number>;
  locked_until: Date | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

// ---- 0004_customer_favourites ----

export interface CustomerFavouritesTable {
  customer_id: string;
  variant_id: string;
  created_at: Generated<Date>;
}

// ---- 0005_order_notifications ----

export interface NotificationOutboxTable {
  id: Generated<string>;
  customer_id: string;
  order_id: string;
  status: string;
  state: Generated<'pending' | 'sent' | 'failed' | 'skipped'>;
  attempts: Generated<number>;
  next_attempt_at: Generated<Date>;
  last_error: string | null;
  created_at: Generated<Date>;
  done_at: Date | null;
}

export interface PushTicketsTable {
  ticket_id: string;
  push_token: string;
  created_at: Generated<Date>;
}

export interface StorefrontTenantDatabase {
  schema_migrations: SchemaMigrationsTable;
  branches: BranchesTable;
  catalog_categories: CatalogCategoriesTable;
  catalog_items: CatalogItemsTable;
  catalog_variants: CatalogVariantsTable;
  catalog_units: CatalogUnitsTable;
  item_overrides: ItemOverridesTable;
  price_cache: PriceCacheTable;
  customers: CustomersTable;
  customer_sessions: CustomerSessionsTable;
  orders: OrdersTable;
  order_lines: OrderLinesTable;
  order_status_history: OrderStatusHistoryTable;
  webhook_inbox: WebhookInboxTable;
  sync_runs: SyncRunsTable;
  staff_users: StaffUsersTable;
  customer_favourites: CustomerFavouritesTable;
  notification_outbox: NotificationOutboxTable;
  push_tickets: PushTicketsTable;
  shop_profile: ShopProfileTable;
}

const SCHEMA_NAME_PATTERN = /^[a-z][a-z0-9_]{0,62}$/;

export function assertValidSchemaName(schemaName: string): void {
  if (!SCHEMA_NAME_PATTERN.test(schemaName)) {
    throw new Error(
      `Invalid storefront schema name "${schemaName}": lowercase, starting with a letter, letters/digits/underscores only.`,
    );
  }
}

/** DATE stays the 'YYYY-MM-DD' text Postgres sent (see apps/api's kysely-client for why); TIMESTAMPTZ stays a Date. */
const PG_TYPES: CustomTypesConfig = {
  getTypeParser: ((oid: number, format?: 'text' | 'binary') =>
    oid === types.builtins.DATE ? (value: string) => value : types.getTypeParser(oid, format)) as CustomTypesConfig['getTypeParser'],
};

export function createStorefrontTenantClient(connectionString: string, schemaName: string): Kysely<StorefrontTenantDatabase> {
  assertValidSchemaName(schemaName);
  const pool = new Pool({ connectionString, options: `-c search_path="${schemaName}"`, types: PG_TYPES });
  // An idle connection that drops would otherwise be an uncaught 'error' and end the process.
  pool.on('error', (err) => console.warn(`[db] idle connection error (${schemaName}): ${err.message}`));
  return new Kysely<StorefrontTenantDatabase>({ dialect: new PostgresDialect({ pool }) });
}
