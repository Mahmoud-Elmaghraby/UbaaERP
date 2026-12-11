# 11: Security review (go-live gate item 1), 2026-12-09

Scope: the go-live gate's first item — permissions on every endpoint, server-side module gating, branch isolation,
tenant isolation, auth and sessions, uploads, secrets in responses and logs — plus a dependency scan (item 2's
`pnpm audit`). Four read-only reviews ran in parallel (tenant isolation, branch / own-record isolation, auth and
sessions, uploads / injection / secrets); every finding below was checked against the code before it was fixed.
Status: **fixed** (in code, with a test where it can be tested), **decision** (waits for the owner), **later**
(recorded, not needed for go-live).

Permanent tests: `apps/api/test/e2e/route-guards.e2e-spec.ts` (every endpoint's login / permission / feature guard
against reviewed allow-lists) and `apps/api/test/e2e/security-review.e2e-spec.ts` (the fixes below).

## Found safe
- Tenant isolation: every logged-in route takes its schema from the signed JWT; schema names are regex-checked
  before any SQL; background jobs use their own loop's schema; no shared "current schema" state; share links and
  `/files/*` are HMAC-signed with expiry; refresh / reset / invite / MFA tokens are random, hashed, and looked up
  inside the caller's schema only.
- Every endpoint needs a login except a reviewed public list; every logged-in endpoint runs the permissions guard;
  every optional module's endpoint runs `PlanFeatureGuard` (route-guards test).
- SQL: every `sql.raw` uses code constants; LIKE values are bound; no `$queryRawUnsafe`.
- Mass assignment: every body goes through a Zod schema that drops unknown keys.
- XSS: no `dangerouslySetInnerHTML` / `innerHTML` in the web app; print templates are JSON config.
- Excel exports use inline strings (no formula injection). The only server-side fetch (exchange rates) has an
  env base URL.
- Secrets: password hashes, TOTP secrets and the ETA client secret never leave the API; TOTP / ETA secrets are
  AES-256-GCM at rest; the error filter hides stacks and SQL in production; the audit log masks secret fields.
- Passwords and PINs: scrypt, constant-time compare. Owner protection (only an Owner manages Owners, one active
  Owner always kept). 2FA can't be skipped.
- Uploads: size limits everywhere, PDF / JPEG / PNG / WebP only, server-made object keys under the tenant's schema,
  `nosniff` on download, path-traversal guard on local storage.

## Findings
| # | Severity | Finding | Status |
|---|---|---|---|
| B1 | High | Express matches routes regardless of case; the branch and rep checks compared the path case-sensitively, so `/Sales-Invoices/<other branch's id>` skipped them | **fixed**: both interceptors lower-case the path; test proves the bypass and the fix |
| A1 | High | `POST /users/me/pos-pin` answered "PIN taken" with no limit — any user could find the supervisors' till PINs and approve their own voids / discounts | **fixed**: 3 "taken" answers per user per 24 h, then setting a PIN is locked |
| A2 | Medium | A `users.manage` / `roles.manage` holder could give themselves (or a role) every permission but Owner | **fixed**: no one changes their own role (an Owner may step down); a non-Owner grants only permissions they hold |
| B2 | Medium | Print types not mapped to a branch: treasury statement, stock transfer / adjustment / count, van settlement | **fixed**: mapped; an unmapped print type is now refused for branch-limited users (customer / supplier statements and HR stay open — see B6) |
| B3 | Medium | A new document made from another branch's source (invoice from an order, return from a delivery…) landed in that branch | **fixed**: source-document ids in the body / query are checked like places |
| B4 | Medium | Channel settlements reachable by id from any branch | **fixed** |
| B5 | Medium | Van settlements reachable by id; `vanWarehouseId` not checked | **fixed** |
| B6 | Medium | HR (employees, payroll runs, payslips) has branch columns but no branch rule | **decision**: is HR company-wide, or per branch? Lists are now filtered row by row (see B7), so a branch-limited user sees only their branch's employees in the plain list |
| B7 | Low-Med | List filtering decided from the first row only (a null branch let the whole list through) | **fixed**: each row on its own; no branch = the main branch; rows with only a vehicle are filtered by the vehicle's branch |
| B8 | Low | Vehicle documents / service plans editable by id from any branch; fleet cost report not filtered | **fixed** (by the vehicle's branch) |
| B9 | Low | Stock reports over every warehouse (item card, movement analysis, valuation summary) | **fixed**: item card / movement analysis need one of the user's warehouses; valuation summary is company-wide like the balance sheet |
| B10 | Low | A manual journal line could name another branch's treasury | **fixed**: line-level places (`lines[].treasuryId`, `lines[].warehouseId`…) are checked |
| B11 | Low | Attachments of another branch's invoice / order / entry / vehicle could be listed, added, downloaded, deleted | **fixed** for branches; rep "own records" on attachments: later |
| C1 | Medium | Sign-in routes take the company from the `x-tenant-schema` header and didn't check it is a registered company: a removed company's leftover schema could be signed in to (and the plan check then gave every module), and each made-up name kept a database pool forever | **fixed**: the six pre-login routes check `public.tenants` first (`AUTH.UNKNOWN_TENANT`), and a schema with no company row gets no modules |
| C2 | Medium | A password change or turning 2FA off left every other session alive | **fixed**: both end every session; the web app signs out after them |
| C3 | Medium | Refresh-token rotation, the 2FA challenge and reset / invite links were read-then-marked in two steps: two requests at once could both pass | **fixed**: each is claimed in one statement; a refresh token seen again over a minute after rotation ends all the user's sessions (stolen copy) |
| C4 | Low-Med | A TOTP code worked again for about 90 s | **fixed**: the last step used is stored (migration 0167); a code at or before it is refused |
| C5 | Low | Sign-in answered faster for an unknown email; the reset request waited for the email | **fixed**: unknown emails do the same hashing; the reset email is sent without waiting |
| C6 | Low | JWT algorithm not pinned | **fixed**: HS256 only, sign and verify |
| D1 | High (once live) | The console email sender logs the whole message: reset / invite links in the production log | **fixed**: production logs recipient and subject only. **Decision**: which email provider (until then resets and invites are not delivered) |
| D2 | Medium | MinIO fell back to the docker-compose password in production | **fixed**: production refuses to start without its own keys |
| D3 | Low | Uploads trusted the declared type (an HTML file sent as `image/png` was accepted) | **fixed**: first bytes must match PDF / JPEG / PNG / WebP (attachments, product images, logo) |
| D4 | Low | A malformed `%` in a `/files/*` link was a 500 | **fixed**: 404 |
| D5 | Medium (behind a proxy) | No `trust proxy`: behind a reverse proxy every user shares one address, so the login rate limits count everyone together | **fixed** as an option: `TRUST_PROXY` env (number of proxies); set it with the hosting decision |

## Decisions for the owner — decided 2026-12-11 (owner approved Claude's recommendations, after a competitor check)
1. **HR branch scope (B6):** HR stays company-wide (Odoo's core keeps employees per company, not per branch); a
   branch-limited user still sees only their branch's employees in the plain lists (B7). No change.
2. **Email provider (D1):** postponed until after go-live. The client's admin creates users with a password and sets
   / resets passwords from the users screen; email is only needed for self-service "forgot password" and invites.
3. **Lockout policy:** temporary lockout, never permanent: it was already built — 5 wrong passwords within 15
   minutes lock the account for 15 minutes (both in the settings hub, `security.lockout*`), the admin can unlock,
   on top of the per-address limits. No change.
4. **Access token lifetime:** keep 15 minutes plus refresh. Already in place: deactivating a user, setting their
   password or force-logout revokes every refresh token, and a refresh re-reads role, permissions and branches, so
   any change reaches the user within 15 minutes. No change.
5. **Reps on attachments:** an attachment follows its document (as in Odoo). **Fixed** 2026-12-11: attachments of
   sales invoices, orders and customers check the rep's own-records scope; covered by the isolation e2e spec.

## Later (not needed for go-live)
- Per-request user / role check (see decision 4); antivirus scan of uploads; audit-log export signing.

## Dependencies (`pnpm audit --prod`, 2026-12-09)
34 advisories (1 critical, 13 high), almost all reached through four direct packages that are one major version
behind. None can be closed by an in-range update; each needs a planned upgrade with a full test run:
| Upgrade | Closes | Effort |
|---|---|---|
| NestJS 10 → 11 (`@nestjs/*`, brings Express 5) | proxy-addr (critical), multer (high: upload DoS), body-parser, qs, file-type, `@nestjs/core` | Medium: Express 5 path syntax and the throttler / passport majors |
| zod 3 → 4 (api, web, contracts) | zod (high) | Medium: error-message API changed; every schema re-checked |
| react-router 6 → 7, i18next 23 → 26 (web) | react-router (high), i18next | Small to medium |
| minio 8 latest, prisma 6 latest / 7 | decode-uri-component, stream-json, fast-xml-parser, deepmerge-ts, effect | Small |
Exposure today: multer / body-parser / qs are reachable before login (any request body); the rest needs a login or
is build-time only. **Recommendation:** NestJS 11 first, as its own task, before go-live (gate item 2). **Done 2026-12-10** (Nest 11.2.12, Express 5.2: the `/files` wildcard renamed `*path`, Express 5's simple query parser kept since no endpoint reads nested query objects; unit, integration and e2e all pass).

**Rest done 2026-12-11:** zod 4; react-router 7.18 (`react-router-dom` replaced by `react-router`); i18next 27 with
react-i18next 18; minio 8.0.7 with `fast-xml-parser` forced to 5.12.1; `effect` 3.22 and `deepmerge-ts` 8 forced
under `@prisma/config` (prisma 6.19.3 is the latest 6.x, and no 7.x release clears them either). Overrides live in
`pnpm-workspace.yaml`. `pnpm audit --prod` now reports nothing open. **Five advisories are ignored there on
purpose**, with the reason beside them: stream-json (3) and decode-uri-component (2), both only through minio's
latest release, both fixed only in ESM majors minio can't load, both in code this app never calls (minio uses
stream-json only for `listenBucketNotification` and query-string only to stringify). Re-check them on every
minio release; the lasting fix would be replacing the minio SDK with the AWS S3 one (a new dependency, so not done
without the owner).

## Automated scans and CI isolation (gate item 2), 2026-12-11
- **Dependabot** (`.github/dependabot.yml`): weekly npm and GitHub Actions updates, minor / patch grouped. Turn on
  "Dependabot security updates" in the GitHub repository settings (owner).
- **CodeQL** (`.github/workflows/codeql.yml`): `security-extended` queries on every PR, master push and weekly.
  Not run yet: it runs on GitHub only once pushed.
- **Isolation tests** (`apps/api/test/e2e/isolation.e2e-spec.ts`, part of `pnpm test`, so CI on every PR):
  company vs company (a second tenant: its password doesn't sign in to the first; a token reads and edits only its own
  company whatever `x-tenant-schema` says; an edited, foreign-key or unsigned token is refused), branch vs branch (a
  branch-limited treasurer neither lists, opens nor creates another branch's treasury), and a user with no
  permissions calling every guarded route of the running app directly (all 403).

## Monitoring (gate item 7), 2026-12-11
Sentry (`@sentry/node` in the API, `@sentry/react` in the web build), both **off until a DSN is set** and never in
the desktop build. Sent: unexpected 5xx errors, outbox events that give up, failed tenant migrations (the alert
CLAUDE.md §3 asked for), unhandled rejections, and pages that crash. Not sent: bodies, cookies, headers, query
strings, IP addresses, user details (the user is an id, the company its schema name). The owner opens the Sentry
account (or a self-hosted, Sentry-compatible one) and sets `SENTRY_DSN` on the API and `VITE_SENTRY_DSN` when building
the web image.
