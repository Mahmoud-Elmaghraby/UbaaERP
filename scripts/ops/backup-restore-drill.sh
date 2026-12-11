#!/bin/sh
# Backup + restore drill for the web database (go-live gate item 7; CLAUDE.md §8: "a backup that has never been
# restored is not verified").
#
#   1. pg_dump the whole database (public + every tenant schema) to $BACKUP_DIR, custom format;
#   2. restore it into a temporary database on the same server;
#   3. check the copy: same schemas, same tables, the same migrations applied per tenant, balanced journals,
#      and no table that is empty in the copy but not in the source;
#   4. drop the temporary database and prune backups older than $KEEP_DAYS.
#
# Exit code 0 = the backup restores and checks out; anything else = the drill failed (and $ALERT_WEBHOOK_URL,
# when set, gets a JSON POST). Run it nightly from cron for the backup, and at least monthly as a drill; record
# each manual run in docs/ops/backup-restore-runbook.md.
#
# Needs pg_dump / pg_restore / psql of the server's major version or newer, and a role that may CREATEDB.
#
#   DATABASE_URL=postgresql://user:pass@host:5432/erp_platform BACKUP_DIR=/var/backups/erp sh backup-restore-drill.sh
#
# Options (environment):
#   DATABASE_URL       the source database (required; a Prisma-style "?schema=public" suffix is ignored)
#   BACKUP_DIR         where dumps are written (default ./backups)
#   KEEP_DAYS          days of dumps kept (default 14; 0 keeps everything)
#   SKIP_DUMP_FILE     restore drill only, from this existing dump instead of taking a new one
#   ALERT_WEBHOOK_URL  optional: receives {"text": "..."} on failure (Slack / Teams / Google Chat style)
set -eu

fail() {
  echo "DRILL FAILED: $*" >&2
  if [ -n "${ALERT_WEBHOOK_URL:-}" ] && command -v curl >/dev/null 2>&1; then
    curl -fsS -m 15 -H 'Content-Type: application/json' \
      --data "{\"text\": \"ERP backup/restore drill failed on $(hostname): $(echo "$*" | tr '"' "'")\"}" \
      "$ALERT_WEBHOOK_URL" >/dev/null || echo "(alert webhook failed too)" >&2
  fi
  exit 1
}

[ -n "${DATABASE_URL:-}" ] || fail "DATABASE_URL is not set"
SOURCE_URL=$(printf '%s' "$DATABASE_URL" | sed -e 's/?schema=[^&]*$//' -e 's/?schema=[^&]*&/?/' -e 's/&schema=[^&]*//')
BACKUP_DIR=${BACKUP_DIR:-./backups}
KEEP_DAYS=${KEEP_DAYS:-14}
STAMP=$(date -u +%Y%m%d-%H%M%S)
DRILL_DB="erp_restore_drill_$(date -u +%Y%m%d%H%M%S)"

# The URL of another database on the same server: swap the path's last segment.
url_for_db() {
  printf '%s' "$SOURCE_URL" | sed -E "s#^([^?]*/)[^/?]+(\\?.*)?\$#\\1$1\\2#"
}
DRILL_URL=$(url_for_db "$DRILL_DB")
ADMIN_URL=$(url_for_db postgres)

q() { psql "$1" -v ON_ERROR_STOP=1 -AtXq -c "$2"; }

cleanup() {
  psql "$ADMIN_URL" -AtXq -c "DROP DATABASE IF EXISTS \"$DRILL_DB\"" >/dev/null 2>&1 || true
  rm -f "${WORK:-/nonexistent}"/*.txt 2>/dev/null || true
  rmdir "${WORK:-/nonexistent}" 2>/dev/null || true
}
trap cleanup EXIT INT TERM
WORK=$(mktemp -d)

# ── 1. Backup ────────────────────────────────────────────────────────────────
mkdir -p "$BACKUP_DIR"
if [ -n "${SKIP_DUMP_FILE:-}" ]; then
  DUMP=$SKIP_DUMP_FILE
  [ -f "$DUMP" ] || fail "dump file not found: $DUMP"
  echo "Using existing dump $DUMP"
else
  DUMP="$BACKUP_DIR/erp-$STAMP.dump"
  echo "Dumping to $DUMP ..."
  pg_dump "$SOURCE_URL" --format=custom --compress=6 --no-owner --no-acl --file="$DUMP.partial" || fail "pg_dump failed"
  mv "$DUMP.partial" "$DUMP"
fi
echo "Dump size: $(du -h "$DUMP" | cut -f1)"

# ── 2. Restore into a temporary database ─────────────────────────────────────
echo "Restoring into $DRILL_DB ..."
q "$ADMIN_URL" "CREATE DATABASE \"$DRILL_DB\"" || fail "cannot create the drill database (does the role have CREATEDB?)"
pg_restore --dbname="$DRILL_URL" --no-owner --no-acl --exit-on-error "$DUMP" || fail "pg_restore failed"

# ── 3. Checks ────────────────────────────────────────────────────────────────
SCHEMAS_SQL="SELECT nspname FROM pg_namespace WHERE nspname NOT LIKE 'pg\\_%' AND nspname <> 'information_schema' ORDER BY 1"
TABLES_SQL="SELECT table_schema || '.' || table_name FROM information_schema.tables
            WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog', 'information_schema') ORDER BY 1"

q "$SOURCE_URL" "$SCHEMAS_SQL" >"$WORK/src-schemas.txt"
q "$DRILL_URL" "$SCHEMAS_SQL" >"$WORK/dst-schemas.txt"
cmp -s "$WORK/src-schemas.txt" "$WORK/dst-schemas.txt" ||
  fail "schemas differ: $(diff "$WORK/src-schemas.txt" "$WORK/dst-schemas.txt" | grep '^[<>]' | head -5 | tr '\n' ' ')"

q "$SOURCE_URL" "$TABLES_SQL" >"$WORK/src-tables.txt"
q "$DRILL_URL" "$TABLES_SQL" >"$WORK/dst-tables.txt"
cmp -s "$WORK/src-tables.txt" "$WORK/dst-tables.txt" ||
  fail "tables differ: $(diff "$WORK/src-tables.txt" "$WORK/dst-tables.txt" | grep '^[<>]' | head -5 | tr '\n' ' ')"
echo "OK  $(wc -l <"$WORK/src-schemas.txt" | tr -d ' ') schemas, $(wc -l <"$WORK/src-tables.txt" | tr -d ' ') tables"

TENANTS=$(q "$DRILL_URL" "SELECT schema_name FROM public.tenants ORDER BY 1") || fail "public.tenants is not readable in the copy"
TENANT_COUNT=0
for t in $TENANTS; do
  TENANT_COUNT=$((TENANT_COUNT + 1))
  src=$(q "$SOURCE_URL" "SELECT count(*) || ' / ' || coalesce(max(migration_file), '-') FROM \"$t\".schema_migrations")
  dst=$(q "$DRILL_URL" "SELECT count(*) || ' / ' || coalesce(max(migration_file), '-') FROM \"$t\".schema_migrations") ||
    fail "tenant $t: schema_migrations missing in the copy"
  [ "$src" = "$dst" ] || fail "tenant $t: migrations differ (source $src, copy $dst)"
  if [ "$(q "$DRILL_URL" "SELECT to_regclass('\"$t\".journal_entry_lines') IS NOT NULL")" = t ]; then
    diff_amt=$(q "$DRILL_URL" "SELECT coalesce(sum(debit_amount), 0) - coalesce(sum(credit_amount), 0) FROM \"$t\".journal_entry_lines")
    [ "$diff_amt" = 0 ] || fail "tenant $t: journals do not balance in the copy (debit - credit = $diff_amt)"
  fi
done
echo "OK  $TENANT_COUNT tenants: migrations match, journals balance"

# Row counts. A live source keeps changing after the dump, so a different count is reported, not failed; a table
# that is empty in the copy while the source has rows is a lost table and fails the drill.
COUNT_SQL="SELECT format('SELECT %L || '' '' || count(*) FROM %I.%I;', table_schema || '.' || table_name, table_schema, table_name)
           FROM information_schema.tables
           WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog', 'information_schema') ORDER BY 1"
q "$DRILL_URL" "$COUNT_SQL" | psql "$DRILL_URL" -AtXq -v ON_ERROR_STOP=1 >"$WORK/dst-counts.txt" || fail "counting rows in the copy failed"
q "$SOURCE_URL" "$COUNT_SQL" | psql "$SOURCE_URL" -AtXq -v ON_ERROR_STOP=1 >"$WORK/src-counts.txt" || fail "counting rows in the source failed"
# Source and copy side by side ("table source copy"); a table missing from either side counts as -1.
awk 'NR == FNR { src[$1] = $2; next } { dst[$1] = $2 } END {
       for (t in src) print t, src[t], (t in dst ? dst[t] : -1)
       for (t in dst) if (!(t in src)) print t, -1, dst[t] }' "$WORK/src-counts.txt" "$WORK/dst-counts.txt" >"$WORK/pairs.txt" ||
  fail "comparing row counts failed"
[ -s "$WORK/pairs.txt" ] || fail "no row counts to compare"
LOST=$(awk '$2 > 0 && $3 <= 0 { print $1 }' "$WORK/pairs.txt" | head -5 | tr '\n' ' ')
[ -z "$LOST" ] || fail "tables empty or missing in the copy but not in the source: $LOST"
DRIFT=$(awk '$2 != $3' "$WORK/pairs.txt" | wc -l | tr -d ' ')
ROWS=$(awk '{ s += $2 } END { print s + 0 }' "$WORK/dst-counts.txt")
echo "OK  $ROWS rows restored; $DRIFT tables changed in the source since the dump (expected only while it is in use)"

# ── 4. Prune ─────────────────────────────────────────────────────────────────
if [ -z "${SKIP_DUMP_FILE:-}" ] && [ "$KEEP_DAYS" -gt 0 ]; then
  find "$BACKUP_DIR" -maxdepth 1 -name 'erp-*.dump' -type f -mtime +"$KEEP_DAYS" -print -delete
fi

echo "DRILL PASSED: $DUMP restores and checks out ($(date -u +%Y-%m-%dT%H:%M:%SZ))"
