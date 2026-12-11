# Storefront phase 1: implementation plan (Alomda wholesale first)

Status: **approved by the owner 2026-12-11** (answers in §10); building in the order of §8.
Product design: [mobile-storefront-design.md](mobile-storefront-design.md). Decisions:
[07-decisions-log.md](../handover/07-decisions-log.md) (2026-12-11).

## 0. What changed and why

On 2026-12-11 the owner changed the order: **build Alomda's wholesale version first, then restaurants and cafés.**
The product is unchanged: it is still one white-label storefront with connectors. Only the first vertical moved. The
reasons:
- Alomda is the only client on Ubaa, so its customers give real feedback.
- Most of the wholesale data already exists in Ubaa: per-customer price lists, credit limit, statement and open
  invoices.
- The MVP is smaller:
  - no modifiers or add-ons;
  - no delivery zones or opening hours;
  - no open sign-up by SMS code, so no SMS provider is needed yet;
  - the order lands as a sales order for review, a flow that already exists.

The café vertical (menu options, zones, hours, phone OTP, the cashier's incoming-orders screen, POS orders) becomes
**phase 1b**. It is built on the same core after Alomda's version runs. Every place below that leaves room for it is
marked *(1b)*.

Phase 1 here covers the storefront backend, the Ubaa connector, the ERP integration API and a small admin panel.
**The customer app (Expo) is phase 2** and is not started until phase 1 is verified.

## 1. Pieces and where they live (monorepo)

```
apps/
  storefront-api/            NEW — NestJS service, separate from apps/api, own database
    src/
      platform/              storefront tenants (clients), connector settings      (Prisma, public schema)
      database/tenant/       Kysely migrations + runner + provisioning, same pattern as apps/api
      modules/
        catalog/             catalogue cache + panel overrides + sync
        customers/           end customers (own auth realm), invites, sessions
        orders/              quote, place (idempotent), status history, push-to-source queue
        statements/          read-through to the connector (B2B)
        connectors/          Connector interface; ubaa/ implementation; fake/ for tests
        webhooks/            inbound ERP webhooks (signed, deduplicated)
      shared/                auth guards, money mapping, tenancy (copied pattern, not imported from apps/api)
  storefront-panel/          NEW — React admin web for the client's staff (phase 1: small, see §6)
  api/                       ERP — gets a new `integrations` module (§4)
  web/                       ERP web — one new Settings tab: integration keys + webhook (§4.6)
libs/
  contracts/src/storefront/  NEW — Zod: app ↔ storefront-api (reused by the Expo app in phase 2)
  contracts/src/integration/ NEW — Zod: storefront-api ↔ ERP integration API v1
  shared-kernel/             Money is reused as is
```

`storefront-api` does **not** import code from `apps/api`. It is a separate deployable that reaches the ERP only over
HTTP. Shared code goes through `libs/` only.

## 2. Storefront backend data model

All amounts are **integer minor units + currency code**, turned into `Money` (shared-kernel) in the domain. Never a
float. **[مستقر §2.5]**

Database: its own Postgres **database** (`storefront`) on the same local docker instance. In production it is the same
server or a separate one, tied to the open hosting decision (design §9.6). It does not decide that.

### 2.1 Public schema (Prisma): platform data only **[مستقر §2.2 split kept]**
- `sf_tenants`: id, slug, schema_name, display name, status, `connector_type` (`ubaa` now; `sheet` later),
  `connector_config` (ERP base URL, API key and webhook secret, **encrypted at rest**), created_at.
- `sf_platform_users`: our own operators who provision clients. Kept minimal.

### 2.2 Tenant schema (Kysely), one per client **[مستقر §2.3: schema-per-tenant, no shared tenant_id tables]**

| Table | Purpose | Key columns |
|---|---|---|
| `catalog_categories` | cache of the source's categories | source_id (unique), name, parent_source_id, sort, synced_at |
| `catalog_items` | cache of products | source_id (unique), category, name, sku, barcode, image_url, active, synced_at |
| `catalog_units` | sellable units per item (piece / box / carton) | item, source_unit_id, name, factor, is_default |
| `catalog_variants` | variants when the source has them | item, source_variant_id, name, attributes JSONB |
| `item_overrides` | **panel-owned**; sync never overwrites it | item, hidden, featured, sort, description, extra images |
| `price_cache` | price per (price list, item, unit) from the source | price_list_ref, item, unit, amount_minor, currency, synced_at |
| `branches` | source branches orders may go to | source_id, name, active *(1b: hours, pickup flag)* |
| `customers` | end customers, **own auth realm** | phone (unique), name, shop_name, source_customer_id (null until linked), default_branch, status `invited/pending_approval/active/rejected/disabled`, origin `invite/signup`, password_hash, invite_code_hash, invite_expires_at, approved_by, approved_at |
| `customer_sessions` | refresh tokens per device | customer, device_id, refresh_hash, push_token *(phase 2)*, last_seen, revoked_at |
| `orders` | the order as the customer placed it | number, customer, branch, **idempotency_key** (unique per customer), status, subtotal/discount/total minor, currency, notes, source_order_id, source_order_number, **push_state** `pending/sent/failed`, push_attempts, next_attempt_at, last_error |
| `order_lines` | | item, unit, variant, qty, unit_price_minor, line_total_minor, note |
| `order_status_history` | every status change | order, from, to, origin `customer/source/system`, at, note |
| `webhook_inbox` | ERP events received | event_id (unique, for dedup), type, payload, received_at, processed_at |
| `sync_runs` | catalogue/price sync log | kind, started_at, finished_at, counts, error |

Not in phase 1, room kept for them:
- *(1b)* `option_groups`, `options` and an order-line `options` column (sizes and add-ons).
- *(1b)* `delivery_zones` and `branch_hours`, plus `orders.fulfilment` (pickup or delivery) and the address.
- *(later)* offers and coupons.

**Cart:** in phase 1 the cart lives in the app. The server offers `POST /orders/quote`, which re-prices a draft cart
from the cache and the customer's price list. Checkout re-prices again, so the app never sets a price. A server-side
cart (shared between devices) is not needed for the first client and can be added without migrations to orders.

### 2.3 Order statuses (storefront side)
`submitted` → `received` (pushed into the source) → `accepted` (confirmed there) → `preparing` / `partially_delivered`
→ `delivered` → `invoiced`. `cancelled` and `rejected` are reachable from the early states.

The mapping from Ubaa events is in §4.4. Every change writes `order_status_history`.

### 2.4 Pushing orders into the source (no message queue) **[same spirit as مستقر §2.7]**
- Placing an order commits `orders` + lines + history with `push_state = pending`, in one transaction.
- A polling worker (a few seconds) claims pending rows `FOR UPDATE SKIP LOCKED` and calls
  `connector.placeOrder(order)` with the order's **idempotency key**. On success it stores
  `source_order_id` / `number` and moves the order to `received`. On failure it retries with back-off and alerts after
  N failures.
- If the ERP is down, the customer still gets "submitted" at once and the order goes through later. No Redis.

## 3. The connector interface

```ts
interface StorefrontConnector {
  syncCatalog(since?: Date): Promise<CatalogDelta>;          // categories, items, units, variants, images, active flags
  syncPrices(priceListRefs: string[], since?: Date): Promise<PriceDelta>;
  getAvailability(itemIds: string[]): Promise<Availability[]>; // optional; Alomda: not shown to customers at first
  listBranches(): Promise<SourceBranch[]>;
  getCustomerContext(sourceCustomerId: string): Promise<CustomerContext>; // price list ref, credit limit, balance, min order
  placeOrder(order: OutboundOrder, idempotencyKey: string): Promise<{ sourceOrderId: string; number: string }>;
  getOrderStatus(sourceOrderId: string): Promise<SourceOrderStatus>;      // fallback when a webhook is missed
  getStatement(sourceCustomerId: string, from: Date, to: Date): Promise<Statement>;   // B2B
  getOpenInvoices(sourceCustomerId: string): Promise<OpenInvoice[]>;                  // B2B
  verifyWebhook(headers, rawBody): WebhookEvent | null;
}
```

Implementations:
- `UbaaConnector` (phase 1).
- `FakeConnector` (an in-memory fake for unit and e2e tests).
- *(later)* `SheetConnector`.

Status still comes in by webhook, so `onStatusChange` in the design becomes the webhook endpoint plus `verifyWebhook`.
A nightly reconcile through `getOrderStatus` catches anything missed.

## 4. ERP side: what touches Ubaa  ⚠️

Everything in this section is a change **inside the ERP**. It runs the ERP's full test suites (unit, integration and
e2e) before each commit.

### 4.1 A new optional feature key **[مستقر §2.8 PlanFeatureGuard]**
- `FEATURE_KEYS.STOREFRONT = 'storefront'` in `shared/plans/feature-catalog.ts`. It is off by default: migration seeds
  `enabled: false` in `tenant_feature_toggles`, like multi-currency. The plan seed decides which plans include it.
- **Every** integration endpoint and the Settings tab check it. The integration API is not called with a user JWT, so
  `PlanFeatureGuard` (which reads `features` from the JWT) cannot see it directly. The new `IntegrationKeyGuard`
  resolves the tenant's plan and toggles through `PlanResolverService` / `FeatureAvailabilityService`, and applies
  the same two layers: the plan ceiling for every method, the tenant toggle for writes. The guard gets a unit test that
  mirrors `PlanFeatureGuard`'s.

### 4.2 Integration API keys (tenant migration)
- Table `integration_api_keys`: id, name, key_prefix, **key_hash** (never the key itself), scopes
  (`catalog:read`, `customers:read`, `orders:write`, `orders:read`, `statements:read`), created_by, created_at,
  last_used_at, revoked_at.
- Key format: `ubk_<tenantId>_<keyId>_<secret>`. The guard finds the tenant schema from the key itself, so there is
  no new table in `public` and no scan of every schema. The key is shown once at creation. Revoking takes effect at
  once.
- Rate-limited (the existing `@nestjs/throttler`) and audited (key id on each write).

### 4.3 Endpoints, `/integration/v1/...` (versioned from day one)

| Endpoint | Scope | Reads / does |
|---|---|---|
| `GET catalog?updated_since=` | catalog:read | products, units, variants, categories, image URLs, active flags; paged; delta by `updated_at` |
| `GET price-lists/:id/prices?updated_since=` | catalog:read | resolved prices per item and unit (category rules expanded, as `PriceListsService` does) |
| `GET branches` | catalog:read | branches |
| `GET customers/:id/context` | customers:read | price list, credit limit, current balance, the tenant's credit mode |
| `GET customers/:id/statement?from&to`, `GET customers/:id/open-invoices` | statements:read | through the existing `shared/statements` code |
| `POST sales-orders` + `Idempotency-Key` header | orders:write | creates a **draft** sales order for the customer and branch through `SalesOrdersService.create` (prices re-checked by the ERP's own rules) |
| `GET sales-orders/:id` | orders:read | status, delivered and invoiced state, numbers |

The storefront sends **no** money decision the ERP has to trust. The ERP prices the order with its own price list and
rules. The credit limit is applied as today, when staff **confirm** the draft order.

### 4.4 Order source and idempotency (tenant migration)
- `sales_orders` gets `source` (`'manual'` default, `'storefront'`) and `external_ref`, with a unique index on
  `(source, external_ref)`. A repeated `POST` with the same key returns the first order and creates nothing new.
- In the ERP's sales-orders list, a filter or badge shows orders that came from the app, so Alomda's staff can find
  them to review.

### 4.5 Status back to the storefront: webhooks from the outbox **[مستقر §2.6 / §2.7]**
- **New outbox events:**
  - `sales.sales_order.confirmed` and `sales.sales_order.cancelled`;
  - written by `SalesOrdersService` inside the same transaction as the status change;
  - not financial, but they must not be lost.
- **Existing events reused:**
  - `sales.delivery.confirmed` (delivered or partly delivered);
  - `sales.sales_invoice.posted` (invoiced).
- **The listener in the integrations module does not call HTTP itself.** A failing URL would make the outbox retry
  every listener on that event, Accounting's included. The listener only inserts a `webhook_deliveries` row, idempotent
  on the outbox event id, and only for orders whose `source = 'storefront'`.
- **A separate small worker sends the deliveries:**
  - each body is signed with HMAC-SHA256 using a per-subscription secret, encrypted with `shared/crypto`;
  - back-off and a retry limit;
  - every attempt is recorded.
- **Tables:**
  - `webhook_subscriptions`: url, secret, event types, active;
  - `webhook_deliveries`: subscription, outbox_event_id (unique), event type, payload, attempts, next_attempt_at,
    status, last_error.
- **Accounting is untouched.** No module calls another directly.

Status mapping:

| Ubaa | Storefront |
|---|---|
| order created (draft) | `received` |
| `sales.sales_order.confirmed` | `accepted` |
| `sales.delivery.confirmed` | `partially_delivered` or `delivered` (from the order's delivered state in the payload) |
| `sales.sales_invoice.posted` (linked to the order) | `invoiced` |
| `sales.sales_order.cancelled` | `cancelled` |

### 4.6 ERP web: Settings → Integrations tab
- Create, list and revoke API keys (the key is shown once).
- Set the webhook URL and secret.
- View recent deliveries and retry one.
- Owner/Admin only, through a new permission `settings.integrations.manage` behind `<Can>` **and** enforced on the
  server. The tab is hidden when `storefront` is off.

## 5. The storefront's own API (for the phase-2 app)

`/app/v1/...`:
- **Sign-in** (owner 2026-12-11: both paths, §10):
  - `auth/accept-invite` (phone + invite code → set password → `active`);
  - `auth/signup` (name, shop name, phone, password → `pending_approval`; the app shows "under review" and nothing
    else until staff approve and link it);
  - `auth/login`;
  - `auth/refresh`;
  - `auth/logout`.
- **Catalogue and prices:**
  - `catalog` (with the customer's prices, from the cache);
  - `orders/quote`.
- **Orders:**
  - `orders` (POST with an `Idempotency-Key`; GET list);
  - `orders/:id` (with status history);
  - `orders/:id/reorder`, which returns a quote.
- **Account:**
  - `account/statement`;
  - `account/open-invoices`;
  - `account/context` (credit and minimum order).

The tokens are a separate JWT realm: their own secret and audience, never accepted by the ERP and the reverse. A
customer sees only their own orders, prices and statement. Every query is scoped by the token's customer id, and tests
prove it.

Phase 1 verifies this API with e2e tests against `FakeConnector`, and one e2e test against a real local Ubaa tenant.
No app is built yet.

## 6. Storefront panel (phase 1: small)

For Alomda's staff, the order review happens **in Ubaa** (the draft sales order). The panel therefore needs only:
- **Customer invites:**
  - pick an Ubaa customer (read through the connector), a phone number and a branch;
  - a one-time invite code is generated for staff to hand over;
  - disable an account.
- **Sign-up requests:**
  - each pending request shows the Ubaa customer(s) whose phone matches, as a suggestion only;
  - staff link it to a customer and set the branch, or reject it;
  - the phone is never linked automatically: without an SMS check, anyone could type a known shop's number.
- **Orders:** the list with push state; retry a failed push.
- **Catalogue:**
  - sync status, and "sync now";
  - hide or feature an item;
  - photos and descriptions as overrides.
- **Client settings:** the ERP URL and key, and a test connection.

Same stack as the ERP web: React, shadcn/ui + Tailwind, TanStack Table, React Query, Zustand, i18n keys, Arabic RTL.
**[مستقر §9.1]**

*(1b)*: the café's incoming-orders screen (sound alert, accept or reject, time to ready).

## 7. Dependencies

- **`storefront-api` and `storefront-panel`:** only packages the repo already uses: NestJS, Kysely, pg, Prisma, zod,
  bcryptjs, passport-jwt, throttler, React and the rest. No new dependency in phase 1.
- **SMS / OTP:** not needed for Alomda (invite codes).
  - An `OtpSender` interface with a `ConsoleOtpSender` (dev/test) is added only in 1b.
  - **Choosing the provider is the owner's decision.**
- **Expo / React Native / FCM:** phase 2. Each will be justified when it is added.

## 8. Order of work (small verified commits)

| # | Commit | Touches ERP? | Verified by |
|---|---|---|---|
| 1 | `libs/contracts`: storefront + integration v1 Zod schemas | no | build, typecheck |
| 2 | `storefront-api` skeleton: Nest app, config, Prisma public schema, tenant migration runner + provisioning, health | no | unit, typecheck, lint |
| 3 | Storefront tenant migrations (§2.2) + repositories | no | integration tests on a real test DB |
| 4 | Customers realm: invite, login, refresh, sessions | no | unit + e2e |
| 5 | Catalogue cache + sync against `FakeConnector`; quote | no | unit + e2e |
| 6 | Orders: place (idempotent), push worker, status history, webhook inbox | no | unit + integration + e2e |
| 7 | ERP: `storefront` feature key, `integration_api_keys`, `IntegrationKeyGuard` | **yes** | ERP unit + integration + e2e |
| 8 | ERP: read endpoints (catalogue, prices, branches, customer context, statement) | **yes** | ERP e2e |
| 9 | ERP: `sales_orders.source/external_ref`, `POST sales-orders`, outbox events, webhook deliveries + sender | **yes** | ERP unit + integration + e2e (incl. Accounting listeners unaffected) |
| 10 | ERP web: Settings → Integrations tab | **yes** | typecheck, lint, browser check |
| 11 | `UbaaConnector` + an end-to-end test: storefront ↔ local Ubaa tenant | no | e2e |
| 12 | `storefront-panel` (§6) | no | typecheck, lint, browser check |

Each ERP commit runs the ERP's whole unit, integration and e2e suites, in the background. CI (lint + typecheck + test)
covers the new apps from commit 2.

## 9. Rules that apply (summary)

| Rule | How it is kept |
|---|---|
| Clean Architecture layers | the same domain / application / infrastructure / presentation split in `storefront-api` |
| Prisma for public, Kysely for tenant schemas **[مستقر]** | the same split in the storefront |
| Schema-per-tenant, no shared `tenant_id` tables **[مستقر]** | each client gets its own storefront schema; the ERP's schemas are never read or written by the storefront |
| Event Bus / Outbox **[مستقر]** | status leaves the ERP only through outbox events; the webhook listener just records a delivery |
| PlanFeatureGuard **[مستقر]** | new `storefront` key, enforced on every integration endpoint by the key guard |
| Money Value Object **[مستقر]** | minor units + currency everywhere; `Money` in the domain |
| Accounting never called directly **[مستقر]** | the storefront creates a sales order only; invoices and entries follow the existing flows |
| i18n, RTL, `<Can>` **[مستقر]** | panel and ERP tab |

## 10. Owner's answers (2026-12-11)

1. **Sign-in: both paths.**
   - Staff invite a customer with a one-time code.
   - **or** the customer signs up with a password and waits while staff approve and link the request in the panel.
   - No SMS provider for now. An SMS check can be added on top later; that provider is still the owner's choice.
2. **Branch:** the customer's default branch, set by staff at invite or approval.
3. **Stock:** not shown in the app in phase 1.
4. **Minimum order:** not known yet. No rule is built; `customer context` carries a nullable minimum so it can be
   added without changing the app.

Not blocking, still postponed from the design (§9): store accounts, pricing, hosting, clients without Ubaa, the café
pilot's details.
