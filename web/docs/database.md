# Database

Hem Web stores imports in SQLite through `better-sqlite3`. The default path is `apps/server/data/hem.sqlite`; set `HERMES_HEALTH_DB_PATH` to change it.

## Migrations

Migrations live in `apps/server/src/db.ts` as a numbered list and track the schema version in SQLite's `user_version`. They run in a transaction at startup. A database created by a newer unsupported application version is rejected rather than modified.

## Backup and restore

SQLite runs in WAL mode. Do not copy only the main database file while the service is running. Create a consistent online backup with SQLite's backup command:

```sh
mkdir -p /secure/backups/hem-web
chmod 700 /secure/backups/hem-web
sqlite3 apps/server/data/hem.sqlite ".backup '/secure/backups/hem-web/hem-$(date +%F).sqlite'"
chmod 600 /secure/backups/hem-web/hem-*.sqlite
```

Encrypt off-host backups. Periodically verify them:

```sh
sqlite3 /secure/backups/hem-web/hem-2026-07-26.sqlite 'PRAGMA integrity_check;'
```

To restore, stop Hem Web first, preserve the current files, and restore into a clean path:

```sh
mv apps/server/data/hem.sqlite apps/server/data/hem.sqlite.previous
rm -f apps/server/data/hem.sqlite-wal apps/server/data/hem.sqlite-shm
sqlite3 /secure/backups/hem-web/hem-2026-07-26.sqlite ".backup 'apps/server/data/hem.sqlite'"
chmod 600 apps/server/data/hem.sqlite
```

Start the service and confirm `/ready` before deleting the preserved database.
