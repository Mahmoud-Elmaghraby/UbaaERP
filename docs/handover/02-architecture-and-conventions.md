# 02: Architecture and conventions

[`/CLAUDE.md`](../../CLAUDE.md) is the binding rulebook: architecture §2, migrations §3, finance §8, frontend §9, safety §16, scope §17, autonomy §18. This page sums up what exists and the shared pieces every change must reuse. Never duplicate them.

## Monorepo (pnpm + turbo)
| Path | What |
|---|---|
| `apps/api` | NestJS API, modular monolith. Kysely for tenant data; Prisma only for the `public` (platform) schema: tenants, plans, migration failures |
| `apps/web` | React + Vite + TanStack Query/Table + Tailwind, RTL Arabic. One feature folder per module: `apps/web/src/features/*` |
| `apps/desktop` | Electron shell, bundled PostgreSQL, NSIS installer (`build-installer.bat`) |
| `libs/contracts` | zod schemas + DTO types shared by API and web. **Rebuild after every change:** `pnpm --filter @erp-platform/contracts build` |
| `libs/shared-kernel` | `Money` value object (minor units, BigInt) and other domain primitives |
| `libs/ui` | Design-system components (`Button`, `DataTable`, `Dialog`, `Badge`, `Can`…) |
| `deploy/demo` | Docker Compose stack for the demo / staging server |
| `docs/` | `handover/` (this), `brand/`, `customers/`, `claude-context/` (history), `project-master-doc.md` (the original master spec) |

API modules (`apps/api/src/modules`):
- accounting
- attachments
- hr
- inventory
- purchases
- sales (includes POS, channels, reps, cheques)
- settings
- treasury
- users-permissions

## Core principles (enforced)
1. **Schema per tenant.**
   - Each company is its own PostgreSQL schema.
   - Tenant migrations live in `apps/api/src/database/tenant/migrations/NNNN_name.ts`. They are auto-discovered and applied in filename order.
   - Provisioning and migrating share the same code path.
   - Add a migration with the next number; never edit an applied one.
   - The owner runs `pnpm --filter api db:migrate`, which migrates every tenant.
2. **Modules don't call each other's services.**
   - Cross-module effects go through the **Outbox**.
   - A financial document writes an `outbox_events` row in the same transaction (`OutboxWriterService.write`).
   - Listeners subscribe with `@OnOutboxEvent('module.entity.action', { requiresFeature })`.
   - **Accounting is never called directly.** It listens and books.
3. **Money** is held in minor units (BigInt strings in the DTOs) through `Money` in shared-kernel. Never use floats.
4. **Posted documents are never edited or deleted.** Corrections are reversing documents: void with a reason and a date, plus a mirror journal entry. See [04-accounting-postings.md](04-accounting-postings.md).
5. **Optional modules and activities** are gated server-side by `PlanFeatureGuard` + `@RequireFeature(FEATURE_KEYS.X)`, and in the web app by `<WhenFeature>`.
   - Plan modules are commercial: accounting, hr…
   - Activity switches are free, per tenant, in Settings › Modules: POS, reps, cheques, marketplaces, installments, deliveries, sales orders… The catalogue is `shared/plans/feature-catalog.ts`.
6. **Permissions** are checked in the API with `@RequirePermissions` / `@RequireAnyPermission`, and in the web app with `<Can>` / `useHasPermission`.
   - Keys per module: e.g. `sales.view/create/post/cancel`, `hr.payroll.manage/approve/pay`, `accounting.view/manage/approve/periods`.
   - Role templates are seeded by the migrations.
7. **i18n:** every UI string is an i18n key. Arabic error messages are keyed by error code in `apps/api/src/shared/errors/error-messages.ar.ts`.

## Shared building blocks: reuse, don't rebuild
| Need | Use | Where |
|---|---|---|
| Transactions | `withTransaction(db, fn)`. Kysely can't nest; pass the `trx` down | `database/tenant/transaction.util.ts` |
| Document numbers | `NumberingSequencesService.allocateNext(trx, key)` (PR-, PP-, LN-, FCN-, FDN-…) | settings module |
| Settings | `APP_SETTINGS` registry + `AppSettingsRepository.get()`; web `useAppSetting()`. The settings-hub UI renders from the registry | `libs/contracts/src/settings/app-settings.contract.ts` |
| Document date checks | `assertDocumentDate(trx, date, { future })` (closed period, future dates); `@CheckDocumentDates('date')` on controllers | `shared/time/document-date-guard.ts` |
| Stock document date checks | `assertStockDocumentDate()`, `laterOutgoingMovements()` (back-date warnings) | `shared/time/stock-document-date.ts` |
| Account-mapping fail-fast | `assertMappingsConfigured`, `assertPostableAccount` | `shared/accounting-mappings/` |
| Treasury access (0155, gaps #101 / #104) | `assertTreasuryAccess(db, userId, treasuryId, 'deposit' \| 'withdraw')` wherever money enters / leaves a treasury; `resolvePaymentTreasury({ …, userId, direction, branchId })` checks the chosen one or picks the default (`findDefaultTreasuryId`: user's default → branch default → main branch); `canUseTreasury` for lists. Transfer destinations need no right. Web: `TreasurySelect direction=… branchId=…` (lookup carries `canDeposit` / `canWithdraw` / `isMyDefault`) | `shared/treasury/treasury-access.ts` |
| Cheque history (0156, gap #46) | `recordChequeEvent` for every cheque step, in its transaction; `lastChequeEvent`, `listChequeHistory`, `assertChequeEntryNotReconciled`, `chequeNotInStatus`, `assertChequeDateNotBefore`, `chequeDetailChanges`. Cheque money movements and the bounce / re-present statement rows are read from `cheque_events`, not from the current status; journal entries of cheque steps are keyed `<type>:<eventId>` (`branchSourceType` strips it) | `shared/cheques/cheque-history.ts` |
| Treasury balances | `TreasuryMovementRegistry`. Each module registers a source (`listMovements`); `assertCanWithdraw` stops cash boxes going negative | `shared/treasury/treasury-movements.ts` |
| Ledger integrity | `LedgerCheckRegistry`. Each module registers its sub-ledger figure; `GET /ledger-integrity` compares each with the GL | `shared/integrity/ledger-checks.ts` |
| Party statements | `shared/statements` (customer / supplier ledgers, aging, balances) | |
| Printing | One `PrintProvider` per document type, registered in the central print service. `PrintProvider.feature` gates plan modules | `shared/printing` |
| Branches | `resolveBranchId`, `branchOfSource`, `mainBranchId`; the global `BranchAccessInterceptor` (route → table map, list filters, 403 `BRANCH.ACCESS_DENIED`) | `shared/branches/` |
| Server-paged lists (0149 / 0150, gaps #59 / #83) | Contract `pageQuerySchema` / `pageSchema(item)` (items, total, limit, offset, totals per currency) and `documentPageQuerySchema` / `documentPageSchema(item)` (adds status / party / dates / branch filters and `statusCounts`). `shared/list-scope`: `listScopeOf`, `branchCondition`, `ownRecordsCondition` apply the branch and reps' own-records rules inside the SQL (the interceptors only trim plain arrays); `paged-documents.ts` `pageDocuments(db, spec, filters, scope, page)` runs one list from a `DocumentListSpec` (FROM with joins aliased `d`, date / branch / rep / party columns, search columns, status expression, order, money totals, derived-tab counts) and folds Arabic spelling in the search (`foldForSearch` / `foldSql`, same as the web's `normalizeForSearch`); `requestedPage` / `documentFiltersOf` / `toDocumentPageDto` for controllers; `chequeSummary` for the cheque cards. **Pattern:** the repository gets `listPage` (keeps its private `toDomain`, adds names), the service `page`, the controller's `GET` is paged when `limit` is sent and returns the old plain array otherwise (pickers, a parent's children). Web: `components/list/server-document-list.tsx` `ServerDocumentList` (a page only declares columns, tabs and export; `embedded` for a tab inside a page) on top of `server-list.tsx` (URL state, debounced search, date presets, totals, export of every page) and `DataTable`'s `server` prop; `PartyFilter`; `PartyPicker` `remote` mode (server search, 30 rows, plus the selected party by id) behind `CustomerPicker` / `SupplierPicker`; `GET /customers/walk-in` for new-document defaults. Integration tests: `sales-document-lists`, `purchase-document-lists`, `product-list`, `sales-invoice-register` | `libs/contracts/src/common`, `shared/list-scope/`, web `components/list/`, `components/party/` |
| Reps' own records | `salesScope` in the JWT (no `sales.view_all` → limited to the linked rep); the global `SalesScopeInterceptor` (route → table map, owned request keys, list filters, 403 `SALES.SCOPE_DENIED`) | `shared/sales-scope/` |
| Stock availability | `StockAvailabilityChecker` (per-item advisory lock + pending outbox quantities) | `shared/catalog/stock-availability-checker.ts` |
| Taxes | the tax engine (rules, document line taxes, withholding) | `shared/taxes` |
| Audit trail (0147, gap #58) | Every write route is covered, enforced by `audit-coverage.spec.ts`: `@AuditChanges(module, entity, { table, children })` (field-level from → to with references named, child rows added / removed / changed), `@AuditEntity` / `@AuditAction` per route, `@AuditedByEvents(reason)` for document controllers, `@NoAudit(reason)`. Emitted as `audit.*` (never a module's own event name: Outbox listeners share the bus). `DomainAuditListener` writes the row; `audit_logs` is append-only. Web: `components/audit/audit-change-list.tsx` | `shared/audit/`, users-permissions module |
| Errors | `BusinessRuleError(message, { code, params })`; `entityNotFound('KEY', id)`, with the keys in `shared/errors/entity-errors.ts` | `shared/errors` |
| Reversal entries | `JournalEntriesService.reverseAutoEntriesOf(db, sourceId, { sourceReferenceTypes, entryDate, description })` | accounting |
| Pricing (web) | `components/product/sale-pricing.ts` is the only price resolver: variant item → product item → category rule → list ± % → normal price | web |
| Scanning (web) | `resolveScan` in `components/product/variant-search.ts` (barcode → pack barcode → SKU → scale barcode, with an Arabic-layout retry) | web |
| Void dialog (web) | `components/document/void-payment-dialog.tsx` (reason + date; optional `title` / `confirmLabel` / `defaultDate`) | web |
| Branch column and filter (web) | `components/list/branch-column.tsx` | web |

## Branches as a dimension (0130)
- **One company:** one chart of accounts and shared master data (customers, items, suppliers, price lists). A branch is a dimension on top of that.
- **Where the branch is stored:**
  - Warehouses and treasuries must have a branch.
  - Document headers carry `branch_id`, and so do journal entries and their lines.
  - Payroll expense is split by each employee's branch.
- **Who sees what:**
  - A user with no `user_branch_access` rows sees everything. An Owner is never limited.
  - The JWT carries `branchIds`, so a user logs in again after their access changes.
  - Company-wide reports (trial balance, balance sheet, general ledger, VAT, integrity) are refused for branch-limited users.
- **Per-branch reports:** P&L, sales analysis, purchase analysis, dashboard.

## Accounting mappings
- `accounting_settings` holds the default accounts: AR, AP, GRNI, inventory, COGS, revenue, VAT, salaries, advances, exchange gain/loss, discounts…
- **Overrides:**
  - per product category: revenue / COGS / inventory (0135);
  - per customer group: AR;
  - per treasury: its chart account;
  - per expense or income item: its account.
- A mapped account can't be deactivated.
- Manual journal lines on control accounts must name the party (0132):
  - AR → customer, AP → supplier;
  - advances and payroll → employee;
  - a treasury account → the treasury;
  - inventory, GRNI and notes accounts are locked to documents.

## Desktop specifics
- The tenant pg Pool has an `'error'` listener; without it an idle drop killed the API.
- `unhandledRejection` is logged.
- The renderer reloads after a crash, and the app quits after 5 crashes.
- Logs are in `C:\ProgramData\ERP Platform\logs\`.
- The installer takes a `pg_dump` before every upgrade.
- `repair.cmd` re-runs setup and migrations.

## Coding conventions seen across the repo
- Every migration starts with a doc comment explaining the why and naming the gap or decision.
- Domain logic is pure functions in `modules/<m>/domain/` with `*.spec.ts` (e.g. `hr/domain/payroll.ts`).
- Services throw coded `BusinessRuleError`s, and every new code gets an Arabic message.
- Controllers get `ZodValidationPipe(schema)` with schemas from contracts; `ParseUUIDPipe` on ids.
- Comments explain the business reason and cite the gap number or migration.
- Tests:
  - unit: jest `--selectProjects unit`;
  - integration: real Postgres, `--selectProjects integration`; each suite cleans its own rows in one shared schema;
  - e2e: needs Prisma, so it runs on the PC.
