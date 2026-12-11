# 08: Dev setup, environments, delivery

## 1. Owner's PC (the source of truth)
- **Repo:** `M:\Projects\erp-platform`, GitHub `Mahmoud-Elmaghraby/UbaaERP`, `master`.
- **Every command for the owner starts with** `cd /d M:\Projects\erp-platform`; he runs cmd from `C:\Users\fawzy`.

**Dev run:**
```
cd /d M:\Projects\erp-platform
docker compose up -d
pnpm install
pnpm build
pnpm --filter @erp-platform/contracts build
pnpm --filter api db:migrate
cd apps\api && pnpm start:dev
:: second terminal
cd /d M:\Projects\erp-platform\apps\web && pnpm dev -- --port 8080
```
- Use port 8080 for the web app; 5173 is in a Windows reserved range.
- **Dev tenants:** `demo` and `alomda`. Owner seed: `pnpm --filter api run db:seed-owner -- <schema> <email> "<password>" "<name>"`.
- **After any change in `libs/`:** rebuild that lib (contracts / shared-kernel / ui) before `start:dev`, or the API fails with "has no exported member".
- **Prisma (public schema):** run `pnpm --filter api db:generate` after a schema change.

**Committing a delivery:**
```
cd /d M:\Projects\erp-platform
pnpm --filter @erp-platform/contracts build
pnpm --filter api db:migrate
git add -A
git commit -m "<message>"
git push
```
- Run these only after the files are on disk. On 2026-11-28 they were run before the files were extracted, and the result was "nothing to commit".
- Git's "LF will be replaced by CRLF" warnings on new files are harmless (autocrlf).

## 2. Demo / staging server (`deploy/demo/`)
- **URL:** https://ubaa.tcronix.com. DNS A record `ubaa` → `169.58.33.103`, on Hostinger DNS for tcronix.com.
- **Server:** Contabo VPS `169.58.33.103`, owned by Musab and shared with makki-platform, nabgha, new-mistak, nmplatform and printos.
  - Access from the owner's PC: `ssh -i M:\Projects\makki-platform\.deploy-keys\id_ed25519_makki root@169.58.33.103`.
  - Claude's shells can't SSH there, so the owner runs the commands.
- **Code:** `/opt/ubaa` (a git clone).
- **Stack:** `deploy/demo/docker-compose.yml`, project `ubaa-demo`: postgres:16 + api + web (Caddy).
  - It sits behind the host nginx: `.env` has `SITE_ADDRESS=:80`, `WEB_HTTP_BIND=127.0.0.1:8090`, `WEB_HTTPS_BIND=127.0.0.1:8453`.
  - The vhost comes from `deploy/demo/nginx-site.conf`. TLS is by certbot (expires 2027-02-15, auto-renews).
  - It has its own DB and secrets in `deploy/demo/.env` (chmod 600).
  - API `TZ=Africa/Cairo`.
- **Update:**
  ```
  cd /opt/ubaa && git pull
  docker compose -f deploy/demo/docker-compose.yml --env-file deploy/demo/.env up -d --build
  ```
  The API container runs `prisma migrate deploy`, the plan seed and the tenant migrations on start.
- **Demo seed:**
  ```
  docker compose -f deploy/demo/docker-compose.yml exec -d api sh -c 'node dist/database/demo/demo-seed.command.js --api http://localhost:4000 > /tmp/seed.log 2>&1'
  ```
  Locally the same seed is `pnpm --filter api db:seed-demo --schema alomda --api http://localhost:4100`. It takes about 20–60 minutes.
- **Seeded data:**
  - 3 branches and warehouses, cash / bank / branch cashboxes;
  - 60 lot-tracked items (piece / box / carton, retail and wholesale prices);
  - 5 suppliers, 3 reps, 25 customers, 14 employees;
  - about 92 days of activity, 2 payroll runs, a loan, a near-expiry lot, POS sessions.
- **Open:** an off-server backup of the `ubaa-demo_db_data` volume (the nightly backup + restore drill is `scripts/ops/backup-restore-drill.sh`, cron line in [docs/ops/backup-restore-and-upgrade.md](../ops/backup-restore-and-upgrade.md); the cron and the off-server copy are not set up); agreeing hosting with Musab; changing the demo password before the client gets it.
- **Not deployed yet:** everything after 2026-11-18 (0129+). The owner wants one update once the batch is done.

## 3. Desktop installer (owner's PC)
```
cd /d M:\Projects\erp-platform
apps\desktop\build-installer.bat
```
- **Output:** `apps\desktop\release\Ubaa-Setup-<version>.exe`. Bump `apps/desktop/package.json` for every release; it is 1.0.0 today.
- **If downloads hang**, set these in PowerShell first:
  ```
  $env:ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"
  $env:ELECTRON_BUILDER_BINARIES_MIRROR="https://npmmirror.com/mirrors/electron-builder-binaries/"
  ```
- **Installing at a customer:** run the new installer over the old one; it takes a `pg_dump` first. Then turn on the activities they need in الإعدادات › الموديولات.
- **Logs:** `C:\ProgramData\ERP Platform\logs\` (setup / api / postgres / desktop). `repair.cmd` (run as admin) re-runs setup and migrations.
- **Pre-delivery checklist:** `docs/claude-context/project-docs/nabgha-installer-lessons-2026-10-15.md`.

## 4. How Claude works in a cloud session (Cowork / Claude Code)
**The two machines:**
- The **device bridge** reaches the owner's PC. Grant the folder `M:\Projects\erp-platform`.
- The **device Linux VM** can read and edit files, but **can't run pnpm / tsc**: Windows junctions break there.
- Typecheck, lint and tests run in the cloud container.

**Rebuilding the cloud harness (about 10 minutes):**
1. On the device: `git bundle create .claude-tmp/repo.bundle master`. Stage it, then `git clone <bundle> erp -b master` in `/home/claude`.
2. Install: `PRISMA_ENGINES_CHECKSUM_IGNORE_MISSING=1 pnpm install --frozen-lockfile`. The api postinstall fails on the blocked Prisma CDN; that is fine.
3. Generate Prisma: in `apps/api`, `npx prisma generate --no-engine` with dummy files in `PRISMA_QUERY_ENGINE_LIBRARY` / `PRISMA_SCHEMA_ENGINE_BINARY`.
4. Build `libs/shared-kernel`, `contracts` and `ui`.
5. Add `harness/prisma-shim.js`: a fake PrismaClient through a `Module._load` hook for `@prisma/client`. `tenant.*` reads and writes `tenants.json`; everything else is a no-op. With no plan, a tenant has full access.
6. Add `harness/env.sh`:
   - `DATABASE_URL=postgresql://postgres@localhost:5433/erpdemo`
   - `NODE_OPTIONS="-r <shim>"`
   - JWT secrets (16+ characters), `JWT_ACCESS_TTL`, `JWT_REFRESH_TTL_DAYS`
   - `PORT=4100`, `CORS_ORIGIN=http://localhost:5173`
   - `STORAGE_DRIVER=local` + `STORAGE_LOCAL_PATH` + `STORAGE_SIGNING_SECRET` + `STORAGE_PUBLIC_BASE_URL`
   - `SECRETS_ENCRYPTION_KEY`
7. Start Postgres 16 as `postgres`, data in `harness/pgdata`:
   - first run: `initdb -A trust`;
   - start: `pg_ctl -D … -o '-p 5433 -k /tmp' -l /tmp/pg.log start` under `setsid nohup`;
   - `create database erpdemo`.
   - It dies between sessions and on tool timeouts; restart it before use.

**Running tests:**
- Unit: `npx jest --config jest.config.js --selectProjects unit`.
- Integration: `npx jest --config jest.config.js --selectProjects integration --testPathPattern '<suite>'`. Each run provisions its own schema.
- **Baseline (2026-12-01): all 49 integration suites pass.** The 13 suites broken by 0130 (`branch_id` NOT NULL on warehouses / treasuries) now give their fixtures `mainBranchId(db)` from `test/integration/tenant-db.ts`; on the way, three stale expectations were brought up to date (valuation entries carry `productVariantId` since 0135, the sales-return listener takes the valuation-events service, a stocktake adjusts by counted − the counted snapshot since gap #28) and `settings-hub` now clears only its own `app_settings` keys (wiping the table raced with `purchases-integrity`, which runs at the same time on the same tenant). E2E baseline: all 23 files pass (2026-12-01: `pos-operations` / `channel-settlements` now switch POS / marketplaces on through `module-toggle-lock.ts`, and `pos-operations` reads the drawer options' `destinations` since #103).
- `hr-leaves` is flaky when run with the other HR suites (shared-schema holidays).

**Light E2E, without the 1-hour demo seed:**
1. Provision: `npx ts-node -T src/database/tenant/provisioning.service.ts "العمدة" alomda owner@alomda.demo Demo@2026 "مدير النظام"`.
2. Start the API: `setsid nohup npx ts-node -T src/main.ts > /tmp/api.log &`. Kill an old instance by PID first; `pkill -f` misses it.
3. Drive data over HTTP:
   - send the header `x-tenant-schema: alomda`;
   - `POST /auth/login` returns `accessToken`;
   - `PATCH /feature-toggles/hr {enabled:true}` turns on HR.
4. Start the web app: `VITE_API_BASE_URL=http://localhost:4100 npx vite --port 5173`.
5. Use Playwright; the login fields are `tenantSchema` / `email` / `password`.

Use 2026 dates: a fresh tenant has no fiscal period before that, so earlier entries stay drafts.

**Never run a foreground command past the 2-minute tool timeout.** Start long jobs with `setsid nohup`.

## 5. Delivering changes to the owner's PC (protocol)
1. **Before:** on the device, compute the md5 (CR stripped) of every file to be changed, and compare it with the cloud base (`git show HEAD:<f> | tr -d '\r' | md5sum`). Stop if anything differs. Record which files are CRLF (`file -b`).
2. Tar the changed and new files to `/mnt/user-data/outputs/<name>.tgz`, then `SendUserFile` to get a `file_uuid`.
3. `device_commit_files` the tar into `M:\Projects\erp-platform\.claude-tmp\`. (It refuses paths inside `.git/`.)
4. On the device: `tar --overwrite -xzf .claude-tmp/<name>.tgz`, then `sed -i 's/\r*$/\r/'` on the files that were CRLF. New files follow their neighbours (LF is fine).
5. Verify the md5 (CR stripped) of every delivered file against the cloud copy.
6. Give the owner the commit commands (§1).

**Notes:**
- `git status` inside the device VM shows every CRLF file as modified. Ignore it; the owner checks from Windows.
- Deleting a device file needs `device_request_delete_permission` (once per session).
- **The bridge drops often.** When it does, send the tarball in chat and record its md5 in the handoff.
