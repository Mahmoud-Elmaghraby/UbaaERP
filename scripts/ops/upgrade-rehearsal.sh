#!/bin/sh
# Upgrade rehearsal on a copy of the data (go-live gate item 7). Before a release reaches the client's server:
#
#   1. restore a recent production dump into a rehearsal database;
#   2. run the NEW build's migrations against it (public / Prisma, the plan seed, every tenant schema) and time them;
#   3. check the copy: no migration_failures, every tenant at the same, latest migration, balanced journals,
#      and no tenant with fewer schema_migrations rows than before;
#   4. keep the rehearsal database (KEEP_DB=1) for a look at the integrity page with the new API, or drop it.
#
# The migrations run as their own commands, never the whole API, so nothing on the copy (outbox, e-invoice,
# email) talks to the outside world. Procedure, timing and sign-off: docs/ops/backup-restore-and-upgrade.md.
#
#   DATABASE_URL=postgresql://user:pass@host:5432/erp_platform DUMP_FILE=backups/erp-20261211-020000.dump \
#     sh scripts/ops/upgrade-rehearsal.sh
#
# Options (environment):
#   DATABASE_URL  any database on the target server; only its host and credentials are used (required)
#   DUMP_FILE     the production dump to rehearse on (required; from backup-restore-drill.sh)
#   MIGRATE_CMD   how to run the new build's migrations; it gets DATABASE_URL pointing at the copy. Default, from a
#                 checkout of the new version with apps/api built (pnpm --filter api build):
#                   cd apps/api && npx prisma migrate deploy && node dist/database/public/seed-plans.command.js
#                     && node dist/database/tenant/migration-runner.service.js
#                 On the docker server, see the runbook (docker compose run ... api).
#   KEEP_DB       1 = keep the rehearsal database afterwards (default 0)
#   PHASE         all (default) | restore | check. On the docker server the restore and the checks run in the db
#                 container (Postgres 16 tools) and the migrations in the api container, so the run is split:
#                 PHASE=restore, then the migrations by hand, then PHASE=check (see the runbook).
#   REHEARSAL_DB  the rehearsal database's name (required with PHASE=restore / check; default a dated name)
#   BEFORE_FILE   where the per-tenant migration counts before the upgrade are kept (default $DUMP_FILE.before)
set -eu

fail() { echo "REHEARSAL FAILED: $*" >&2; exit 1; }

[ -n "${DATABASE_URL:-}" ] || fail "DATABASE_URL is not set"
[ -n "${DUMP_FILE:-}" ] && [ -f "$DUMP_FILE" ] || fail "DUMP_FILE is not set or not found"
PHASE=${PHASE:-all}
case "$PHASE" in all | restore | check) ;; *) fail "PHASE must be all, restore or check" ;; esac
[ "$PHASE" = all ] || [ -n "${REHEARSAL_DB:-}" ] || fail "REHEARSAL_DB is required with PHASE=$PHASE"
BEFORE_FILE=${BEFORE_FILE:-"$DUMP_FILE.before"}
BASE_URL=$(printf '%s' "$DATABASE_URL" | sed -e 's/?schema=[^&]*$//' -e 's/?schema=[^&]*&/?/' -e 's/&schema=[^&]*//')
REHEARSAL_DB=${REHEARSAL_DB:-"erp_upgrade_rehearsal_$(date -u +%Y%m%d%H%M%S)"}
url_for_db() { printf '%s' "$BASE_URL" | sed -E "s#^([^?]*/)[^/?]+(\\?.*)?\$#\\1$1\\2#"; }
COPY_URL=$(url_for_db "$REHEARSAL_DB")
ADMIN_URL=$(url_for_db postgres)
q() { psql "$1" -v ON_ERROR_STOP=1 -AtXq -c "$2"; }

cleanup() {
  if [ "${KEEP_DB:-0}" = 1 ] || [ "$PHASE" = restore ]; then
    echo "Kept $REHEARSAL_DB (drop it with: DROP DATABASE \"$REHEARSAL_DB\";)"
  else
    psql "$ADMIN_URL" -AtXq -c "DROP DATABASE IF EXISTS \"$REHEARSAL_DB\"" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT INT TERM

# ── 1. Restore the copy ──────────────────────────────────────────────────────
if [ "$PHASE" != check ]; then
echo "Restoring $DUMP_FILE into $REHEARSAL_DB ..."
q "$ADMIN_URL" "CREATE DATABASE \"$REHEARSAL_DB\"" || fail "cannot create the rehearsal database (CREATEDB?)"
pg_restore --dbname="$COPY_URL" --no-owner --no-acl --exit-on-error "$DUMP_FILE" || fail "pg_restore failed"

before_counts() {
  for t in $(q "$COPY_URL" "SELECT schema_name FROM public.tenants ORDER BY 1"); do
    echo "$t $(q "$COPY_URL" "SELECT count(*) FROM \"$t\".schema_migrations")"
  done
}
before_counts >"$BEFORE_FILE"
# Failures already recorded in production are old news; only ones the new migrations add fail the rehearsal.
echo "__restored_at__ $(q "$COPY_URL" "SELECT floor(extract(epoch FROM now()))")" >>"$BEFORE_FILE"
echo "Copy restored: $(grep -vc "^__" "$BEFORE_FILE" || true) tenants (counts kept in $BEFORE_FILE)"
fi
[ "$PHASE" != restore ] || { echo "Now run the new build's migrations with DATABASE_URL=$(printf '%s' "$COPY_URL" | sed -E 's#//[^@]*@#//***@#'), then PHASE=check."; exit 0; }

# ── 2. The new build's migrations ────────────────────────────────────────────
ELAPSED="(timed by hand)"
if [ "$PHASE" = all ]; then
MIGRATE_CMD=${MIGRATE_CMD:-"cd apps/api && npx prisma migrate deploy && node dist/database/public/seed-plans.command.js && node dist/database/tenant/migration-runner.service.js"}
echo "Migrating the copy: $MIGRATE_CMD"
START=$(date +%s)
DATABASE_URL="$COPY_URL?schema=public" sh -c "$MIGRATE_CMD" || fail "the migration command failed"
ELAPSED=$(($(date +%s) - START))
ELAPSED="$ELAPSED"s
echo "Migrations took $ELAPSED (plan the maintenance window from this, plus the backup)"
fi
[ -f "$BEFORE_FILE" ] || fail "no counts from before the upgrade ($BEFORE_FILE)"

# ── 3. Checks ────────────────────────────────────────────────────────────────
RESTORED_AT=$(awk '$1 == "__restored_at__" { print $2 }' "$BEFORE_FILE")
[ -n "$RESTORED_AT" ] || fail "no restore time in $BEFORE_FILE"
NEW_FAILURES="FROM public.migration_failures f JOIN public.tenants t ON t.id = f.tenant_id
              WHERE f.resolved_at IS NULL AND f.created_at >= to_timestamp($RESTORED_AT) AT TIME ZONE 'UTC'"
FAILURES=$(q "$COPY_URL" "SELECT count(*) $NEW_FAILURES")
[ "$FAILURES" = 0 ] || fail "$FAILURES new rows in migration_failures: $(q "$COPY_URL" "SELECT string_agg(t.schema_name || ' ' || f.migration_file || ': ' || left(f.error, 120), ' | ') $NEW_FAILURES")"
OLD=$(q "$COPY_URL" "SELECT count(*) FROM public.migration_failures WHERE resolved_at IS NULL")
[ "$OLD" = 0 ] || echo "note: $OLD unresolved migration_failures rows came with the data (resolve them with db:migrate:retry)"

LATEST=""
for t in $(q "$COPY_URL" "SELECT schema_name FROM public.tenants ORDER BY 1"); do
  now=$(q "$COPY_URL" "SELECT count(*) || ' ' || max(migration_file) FROM \"$t\".schema_migrations")
  count=${now%% *}
  last=${now#* }
  was=$(awk -v t="$t" '$1 == t { print $2 }' "$BEFORE_FILE")
  [ "$count" -ge "${was:-0}" ] || fail "tenant $t lost schema_migrations rows ($was → $count)"
  if [ -z "$LATEST" ]; then LATEST=$last; fi
  [ "$last" = "$LATEST" ] || fail "tenants are on different migrations ($t: $last, others: $LATEST)"
  diff_amt=$(q "$COPY_URL" "SELECT coalesce(sum(debit_amount), 0) - coalesce(sum(credit_amount), 0) FROM \"$t\".journal_entry_lines")
  [ "$diff_amt" = 0 ] || fail "tenant $t: journals do not balance after the migrations (debit - credit = $diff_amt)"
  echo "OK  $t: ${was:-0} → $count migrations, latest $last, journals balance"
done

echo "REHEARSAL PASSED ($ELAPSED of migrations): every tenant on $LATEST."
echo "Next (runbook step 4): with KEEP_DB=1, point a new API at the copy and compare its integrity page with production's."
