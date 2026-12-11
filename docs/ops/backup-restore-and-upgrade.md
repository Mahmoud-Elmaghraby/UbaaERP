# Backups, restore drill and upgrade rehearsal (web)

Go-live gate item 7 ([09-roadmap-backlog.md](../handover/09-roadmap-backlog.md)); CLAUDE.md §8: a backup that has never
been restored is not verified. The desktop build has its own backups (apps/desktop/README.md).

Scripts (POSIX `sh`, need `pg_dump` / `pg_restore` / `psql` of the server's Postgres major version or newer):

| Script | What it does |
|---|---|
| `scripts/ops/backup-restore-drill.sh` | `pg_dump` of the whole database → restore into a temporary database → checks → drop it; prunes dumps older than `KEEP_DAYS` |
| `scripts/ops/upgrade-rehearsal.sh` | restores a dump into a rehearsal database, runs the new build's migrations on it, checks every tenant |

Both exit non-zero on any failure. `backup-restore-drill.sh` also POSTs to `ALERT_WEBHOOK_URL` when set.

## 1. Nightly backup + drill

The drill checks: the same schemas and tables as the source; per tenant the same `schema_migrations` count and latest
file; journals balance (debits = credits); no table empty in the copy while the source has rows. Row counts that
moved after the dump (the source was in use) are reported, not failed.

On a docker-compose server (`deploy/demo` layout: the `db` service runs postgres:16-alpine), from the repo checkout:

```sh
# crontab -e   (02:30 Cairo every night; the dump lands on the host in /var/backups/ubaa)
30 2 * * * cd /opt/ubaa && docker compose -f deploy/demo/docker-compose.yml exec -T \
  -e DATABASE_URL=postgresql://ubaa:$DB_PASSWORD@localhost:5432/ubaa -e BACKUP_DIR=/backups -e KEEP_DAYS=14 \
  db sh -s < scripts/ops/backup-restore-drill.sh >> /var/log/ubaa-backup.log 2>&1
```

The `db` service needs a `/backups` bind mount (`- /var/backups/ubaa:/backups`) for the dumps to leave the container,
and the dumps must also be copied **off the server** (another host or object storage). The off-server copy depends
on the production hosting decision (CLAUDE.md §6, deferred) and is not set up.

Locally (dev database in docker on port 5434; from Git Bash, set `MSYS_NO_PATHCONV=1` first or `/tmp/...` paths
are rewritten to Windows paths):

```sh
docker exec -i -e DATABASE_URL=postgresql://erp:erp_dev_password@localhost:5432/erp_platform -e BACKUP_DIR=/tmp/bk \
  erp-platform-postgres-1 sh -s < scripts/ops/backup-restore-drill.sh
```

### Monthly manual drill record

Once a month, someone reads the last night's log line `DRILL PASSED`, and once a quarter restores the latest
off-server copy by hand with `SKIP_DUMP_FILE=<file>`. Record each:

| Date | Who | Dump | Result | Notes |
|---|---|---|---|---|
| 2026-12-11 | Claude (local dev DB) | fresh, 84 MB | **passed**: 15 schemas, 2142 tables, 14 tenants, ~1.01 M rows; restore ~5 min | dev data, not production |

Upgrade rehearsal, 2026-12-11, same dump on the local dev DB: restore, migrations (~1 min) and checks ran end to end;
the check **failed as it should** on leftover test tenants of the dev DB (e.g. `test_integration_f128c51bbe`:
tables that exist without their `schema_migrations` row, so 0020 / 0090 / 0160 re-ran and hit "already exists").
`alomda` was not among them. A real rehearsal on production data has not been run yet.

## 2. Upgrade rehearsal (before every release to the client)

1. Take a fresh production dump (the nightly one, or run the drill by hand) and copy it to the **test server**, never
   the shared Makki server and never production.
2. Build the new version there (`git pull`, `docker compose ... build api`).
3. Rehearse in three steps: restore and checks in the `db` container (Postgres 16 tools), the migrations in a
   one-off container of the new api image (it has the build):
   ```sh
   C="docker compose -f deploy/demo/docker-compose.yml"
   U=postgresql://ubaa:$DB_PASSWORD@localhost:5432/ubaa
   R=erp_upgrade_rehearsal_$(date +%Y%m%d)
   $C exec -T -e DATABASE_URL=$U -e DUMP_FILE=/backups/<file>.dump -e REHEARSAL_DB=$R -e PHASE=restore \
     db sh -s < scripts/ops/upgrade-rehearsal.sh
   time $C run --rm --no-deps -e DATABASE_URL="postgresql://ubaa:$DB_PASSWORD@db:5432/$R?schema=public" --entrypoint sh api \
     -c 'npx prisma migrate deploy && node dist/database/public/seed-plans.command.js && node dist/database/tenant/migration-runner.service.js'
   $C exec -T -e DATABASE_URL=$U -e DUMP_FILE=/backups/<file>.dump -e REHEARSAL_DB=$R -e PHASE=check -e KEEP_DB=1 \
     db sh -s < scripts/ops/upgrade-rehearsal.sh
   ```
   Run the migrations only after `PHASE=restore` printed its "Copy restored" line: `prisma migrate deploy`
   creates a missing database by itself, so a failed restore would otherwise be "migrated" as an empty database.
   From a machine with the Postgres 16 client and a built checkout, one `PHASE=all` run does the three and times
   the migrations itself.
   Only the migration commands run, never the API itself, so nothing on the copy reaches the outside world (e-invoice,
   email, outbox).
4. With `KEEP_DB=1`, start the new API against the copy **on an internal docker network (no internet)** and open
   the integrity page (accounting → integrity) for each company: it must show the same differences as production's
   before the upgrade (normally none).
5. Note the migration time (`time` above, or the script's line): the maintenance window is backup + that time + a margin.
6. Release to production only after 3–5 pass: backup first (the drill), then `up -d --build`, then the integrity page.

### Rollback

The migrations are forward-only. A failed upgrade is rolled back by restoring the pre-upgrade dump (`pg_restore
--clean --if-exists` into the production database, API stopped) and redeploying the previous image tag. That is
exactly what the drill exercises, so a passing drill is the proof the rollback works.
