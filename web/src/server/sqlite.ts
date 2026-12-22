import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

import { SqliteClient } from "@effect/sql-sqlite-node";
import { Data, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import type { SqlError } from "effect/sql/SqlError";

import { AppConfig } from "./app-config.ts";
import { parseRfc3339 } from "./date-time.ts";

export const LATEST_DATABASE_VERSION = 6;

export class DatabaseError extends Data.TaggedError("DatabaseError")<{
  readonly cause?: unknown;
  readonly message: string;
}> {}

export interface DatabaseLayerOptions {
  readonly filename: string;
  readonly migrate?: boolean;
  readonly readonly?: boolean;
}

interface DatabaseMigration {
  readonly migrate: (sql: SqlClient.SqlClient) => Effect.Effect<void, DatabaseError | SqlError>;
  readonly version: number;
}

export function databaseLayer(
  options: DatabaseLayerOptions,
): Layer.Layer<SqliteClient.SqliteClient | SqlClient.SqlClient, DatabaseError | SqlError> {
  const isReadonly = options.readonly === true;
  const shouldMigrate = !isReadonly && options.migrate !== false;

  const ensureDirectory = Layer.effectDiscard(
    isReadonly || options.filename === ":memory:"
      ? Effect.void
      : Effect.try({
          catch: (cause) =>
            new DatabaseError({
              cause,
              message: `Could not create database directory for ${options.filename}`,
            }),
          try: () => {
            mkdirSync(dirname(options.filename), { recursive: true });
          },
        }),
  );

  const clientLayer = SqliteClient.layer({
    busyTimeout: "5 seconds",
    filename: options.filename,
    readonly: isReadonly,
  }).pipe(Layer.provide(ensureDirectory));

  const initializeLayer = Layer.effectDiscard(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql.unsafe("PRAGMA foreign_keys = ON");
      if (isReadonly) {
        yield* verifyReadableDatabase();
      } else if (shouldMigrate) {
        yield* migrateDatabase();
      }
    }),
  );

  return initializeLayer.pipe(Layer.provideMerge(clientLayer));
}

export const DatabaseLayer: Layer.Layer<
  SqliteClient.SqliteClient | SqlClient.SqlClient,
  DatabaseError | SqlError,
  AppConfig
> = Layer.unwrap(Effect.map(AppConfig, (config) => databaseLayer({ filename: config.dbPath })));

export function readDatabaseVersion(): Effect.Effect<
  number,
  DatabaseError | SqlError,
  SqlClient.SqlClient
> {
  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ readonly user_version: unknown }>`PRAGMA user_version`;
    const currentVersion = rows[0]?.user_version;
    if (typeof currentVersion !== "number") {
      return yield* new DatabaseError({ message: "Could not read the database version" });
    }
    return currentVersion;
  });
}

export function verifyReadableDatabase(): Effect.Effect<
  void,
  DatabaseError | SqlError,
  SqlClient.SqlClient
> {
  return Effect.gen(function* () {
    const currentVersion = yield* readDatabaseVersion();
    if (currentVersion > LATEST_DATABASE_VERSION) {
      return yield* new DatabaseError({
        message: `Database version ${currentVersion} is newer than supported version ${LATEST_DATABASE_VERSION}`,
      });
    }
    if (currentVersion < LATEST_DATABASE_VERSION) {
      return yield* new DatabaseError({
        message: `Database version ${currentVersion} is older than required version ${LATEST_DATABASE_VERSION}; start Hem Web once to migrate it`,
      });
    }
  });
}

export function migrateDatabase(
  targetVersion = LATEST_DATABASE_VERSION,
): Effect.Effect<void, DatabaseError | SqlError, SqlClient.SqlClient> {
  return Effect.gen(function* () {
    if (targetVersion < 0 || targetVersion > LATEST_DATABASE_VERSION) {
      return yield* new DatabaseError({
        message: `Unsupported target database version ${targetVersion}`,
      });
    }

    const sql = yield* SqlClient.SqlClient;
    const currentVersion = yield* readDatabaseVersion();
    if (currentVersion > LATEST_DATABASE_VERSION) {
      return yield* new DatabaseError({
        message: `Database version ${currentVersion} is newer than supported version ${LATEST_DATABASE_VERSION}`,
      });
    }

    let migratedVersion = currentVersion;
    for (const migration of DATABASE_MIGRATIONS) {
      if (migration.version <= migratedVersion) {
        continue;
      }
      if (migration.version > targetVersion) {
        break;
      }
      if (migration.version !== migratedVersion + 1) {
        return yield* new DatabaseError({
          message: `Missing database migration after version ${migratedVersion}`,
        });
      }

      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* migration.migrate(sql);
          yield* sql.unsafe(`PRAGMA user_version = ${migration.version}`);
        }),
      );
      migratedVersion = migration.version;
    }

    if (migratedVersion !== targetVersion) {
      return yield* new DatabaseError({
        message: `Missing database migration after version ${migratedVersion}`,
      });
    }
  });
}

function executeStatements(
  sql: SqlClient.SqlClient,
  statements: ReadonlyArray<string>,
): Effect.Effect<void, SqlError> {
  return Effect.forEach(statements, (statement) => sql.unsafe(statement).pipe(Effect.asVoid), {
    discard: true,
  });
}

const DATABASE_MIGRATIONS: ReadonlyArray<DatabaseMigration> = [
  {
    version: 1,
    migrate: (sql) =>
      executeStatements(sql, [
        `CREATE TABLE IF NOT EXISTS imports (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          schema_version INTEGER NOT NULL,
          range_start TEXT NOT NULL,
          range_end TEXT NOT NULL,
          range_kind TEXT NOT NULL,
          range_calendar TEXT NOT NULL,
          range_time_zone TEXT NOT NULL,
          source_key TEXT NOT NULL,
          source_app TEXT,
          source_bundle_identifier TEXT,
          source_device_identifier TEXT,
          source_device_name TEXT,
          generated_at TEXT NOT NULL,
          payload_hash TEXT NOT NULL,
          raw_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE (schema_version, range_start, range_end, source_key)
        )`,
        `CREATE TABLE IF NOT EXISTS daily_metrics (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          source_key TEXT NOT NULL,
          date TEXT NOT NULL,
          metric TEXT NOT NULL,
          value REAL NOT NULL,
          unit TEXT NOT NULL,
          import_id INTEGER NOT NULL REFERENCES imports(id),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE (source_key, date, metric)
        )`,
        `CREATE TABLE IF NOT EXISTS samples (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          source_key TEXT NOT NULL,
          type TEXT NOT NULL,
          start TEXT NOT NULL,
          end TEXT NOT NULL,
          value REAL NOT NULL,
          unit TEXT NOT NULL,
          import_id INTEGER NOT NULL REFERENCES imports(id),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE (source_key, type, start, end, unit)
        )`,
        `CREATE TABLE IF NOT EXISTS category_samples (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          source_key TEXT NOT NULL,
          type TEXT NOT NULL,
          start TEXT NOT NULL,
          end TEXT NOT NULL,
          value TEXT NOT NULL,
          import_id INTEGER NOT NULL REFERENCES imports(id),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE (source_key, type, start, end, value)
        )`,
        `CREATE TABLE IF NOT EXISTS workouts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          source_key TEXT NOT NULL,
          workout_key TEXT NOT NULL,
          external_id TEXT,
          activity_type TEXT NOT NULL,
          start TEXT NOT NULL,
          end TEXT NOT NULL,
          duration_value REAL,
          duration_unit TEXT,
          active_energy_value REAL,
          active_energy_unit TEXT,
          distance_value REAL,
          distance_unit TEXT,
          import_id INTEGER NOT NULL REFERENCES imports(id),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE (source_key, workout_key)
        )`,
        `CREATE TABLE IF NOT EXISTS sleep (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          source_key TEXT NOT NULL,
          start TEXT NOT NULL,
          end TEXT NOT NULL,
          value TEXT NOT NULL,
          import_id INTEGER NOT NULL REFERENCES imports(id),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE (source_key, start, end, value)
        )`,
        `CREATE INDEX IF NOT EXISTS imports_source_range_idx
         ON imports (source_key, range_start, range_end, id)`,
        `CREATE INDEX IF NOT EXISTS daily_metrics_source_metric_date_idx
         ON daily_metrics (source_key, metric, date)`,
        `CREATE INDEX IF NOT EXISTS samples_source_type_interval_idx
         ON samples (source_key, type, start, end)`,
        `CREATE INDEX IF NOT EXISTS category_samples_source_type_value_interval_idx
         ON category_samples (source_key, type, value, start, end)`,
        `CREATE INDEX IF NOT EXISTS workouts_source_activity_interval_idx
         ON workouts (source_key, activity_type, start, end)`,
        `CREATE INDEX IF NOT EXISTS sleep_source_value_interval_idx
         ON sleep (source_key, value, start, end)`,
      ]),
  },
  {
    version: 2,
    migrate: addNormalizedTimestampColumns,
  },
  {
    version: 3,
    migrate: (sql) =>
      executeStatements(sql, [
        "ALTER TABLE samples ADD COLUMN external_id TEXT",
        "ALTER TABLE category_samples ADD COLUMN external_id TEXT",
        "ALTER TABLE sleep ADD COLUMN external_id TEXT",
        `CREATE UNIQUE INDEX samples_source_external_id_idx
         ON samples (source_key, external_id)
         WHERE external_id IS NOT NULL`,
        `CREATE UNIQUE INDEX category_samples_source_external_id_idx
         ON category_samples (source_key, external_id)
         WHERE external_id IS NOT NULL`,
        `CREATE UNIQUE INDEX sleep_source_external_id_idx
         ON sleep (source_key, external_id)
         WHERE external_id IS NOT NULL`,
      ]),
  },
  {
    version: 4,
    migrate: (sql) =>
      executeStatements(sql, [
        `CREATE INDEX imports_page_idx
         ON imports (range_start_ms DESC, id DESC)`,
        `CREATE INDEX daily_metrics_page_idx
         ON daily_metrics (date, metric, id)`,
        `CREATE INDEX samples_page_idx
         ON samples (start_ms, type, id)`,
        `CREATE INDEX category_samples_page_idx
         ON category_samples (start_ms, type, value, id)`,
        `CREATE INDEX workouts_page_idx
         ON workouts (start_ms, activity_type, id)`,
        `CREATE INDEX sleep_page_idx
         ON sleep (start_ms, value, id)`,
      ]),
  },
  {
    version: 5,
    migrate: (sql) =>
      executeStatements(sql, [
        `CREATE INDEX imports_source_updated_idx
         ON imports (source_key, updated_at DESC, id DESC)`,
      ]),
  },
  {
    version: 6,
    migrate: allowSimultaneousIdentifiedRecords,
  },
];

/**
 * Limits the natural-key uniqueness of samples and sleep to rows without an external ID, so
 * distinct HealthKit records with the same timestamps can coexist. SQLite cannot drop a table's
 * UNIQUE constraint, so each table is rebuilt with its rows and IDs unchanged.
 */
function allowSimultaneousIdentifiedRecords(
  sql: SqlClient.SqlClient,
): Effect.Effect<void, DatabaseError | SqlError> {
  return Effect.gen(function* () {
    yield* rebuildRecordTable(sql, "samples", {
      columns: ["type TEXT NOT NULL", "value REAL NOT NULL", "unit TEXT NOT NULL"],
      intervalIndex: ["samples_source_type_interval_idx", "source_key, type, start_ms, end_ms"],
      naturalKey: "source_key, type, start, end, unit",
      pageIndex: "start_ms, type, id",
    });
    yield* rebuildRecordTable(sql, "category_samples", {
      columns: ["type TEXT NOT NULL", "value TEXT NOT NULL"],
      intervalIndex: [
        "category_samples_source_type_value_interval_idx",
        "source_key, type, value, start_ms, end_ms",
      ],
      naturalKey: "source_key, type, start, end, value",
      pageIndex: "start_ms, type, value, id",
    });
    yield* rebuildRecordTable(sql, "sleep", {
      columns: ["value TEXT NOT NULL"],
      intervalIndex: ["sleep_source_value_interval_idx", "source_key, value, start_ms, end_ms"],
      naturalKey: "source_key, start, end, value",
      pageIndex: "start_ms, value, id",
    });
  });
}

function rebuildRecordTable(
  sql: SqlClient.SqlClient,
  table: string,
  definition: {
    readonly columns: ReadonlyArray<string>;
    readonly intervalIndex: readonly [name: string, columns: string];
    readonly naturalKey: string;
    readonly pageIndex: string;
  },
): Effect.Effect<void, DatabaseError | SqlError> {
  const rebuilt = `${table}_rebuilt`;
  const columnNames = [
    "id",
    "source_key",
    ...definition.columns.map((column) => column.split(" ")[0]),
    "external_id",
    "start",
    "end",
    "start_ms",
    "end_ms",
    "import_id",
    "created_at",
    "updated_at",
  ].join(", ");

  return Effect.gen(function* () {
    yield* executeStatements(sql, [
      `CREATE TABLE ${rebuilt} (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        source_key TEXT NOT NULL,
        ${definition.columns.join(",\n        ")},
        external_id TEXT,
        start TEXT NOT NULL,
        end TEXT NOT NULL,
        start_ms INTEGER,
        end_ms INTEGER,
        import_id INTEGER NOT NULL REFERENCES imports(id),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `INSERT INTO ${rebuilt} (${columnNames}) SELECT ${columnNames} FROM ${table}`,
    ]);

    const [counts] = yield* sql.unsafe<{ readonly after: number; readonly before: number }>(
      `SELECT (SELECT COUNT(*) FROM ${table}) AS before, (SELECT COUNT(*) FROM ${rebuilt}) AS after`,
    );
    if (counts.before !== counts.after) {
      return yield* new DatabaseError({
        message: `Copied ${counts.after} of ${counts.before} rows while rebuilding ${table}`,
      });
    }

    const [intervalIndexName, intervalIndexColumns] = definition.intervalIndex;
    yield* executeStatements(sql, [
      `DROP TABLE ${table}`,
      `ALTER TABLE ${rebuilt} RENAME TO ${table}`,
      `CREATE UNIQUE INDEX ${table}_source_external_id_idx
       ON ${table} (source_key, external_id)
       WHERE external_id IS NOT NULL`,
      `CREATE UNIQUE INDEX ${table}_source_natural_key_idx
       ON ${table} (${definition.naturalKey})
       WHERE external_id IS NULL`,
      `CREATE INDEX ${intervalIndexName} ON ${table} (${intervalIndexColumns})`,
      `CREATE INDEX ${table}_page_idx ON ${table} (${definition.pageIndex})`,
    ]);
  });
}

function addNormalizedTimestampColumns(
  sql: SqlClient.SqlClient,
): Effect.Effect<void, DatabaseError | SqlError> {
  return Effect.gen(function* () {
    yield* executeStatements(sql, [
      "ALTER TABLE imports ADD COLUMN range_start_ms INTEGER",
      "ALTER TABLE imports ADD COLUMN range_end_ms INTEGER",
      "ALTER TABLE samples ADD COLUMN start_ms INTEGER",
      "ALTER TABLE samples ADD COLUMN end_ms INTEGER",
      "ALTER TABLE category_samples ADD COLUMN start_ms INTEGER",
      "ALTER TABLE category_samples ADD COLUMN end_ms INTEGER",
      "ALTER TABLE workouts ADD COLUMN start_ms INTEGER",
      "ALTER TABLE workouts ADD COLUMN end_ms INTEGER",
      "ALTER TABLE sleep ADD COLUMN start_ms INTEGER",
      "ALTER TABLE sleep ADD COLUMN end_ms INTEGER",
    ]);

    yield* backfillTimestampColumns(sql, "imports", ["range_start", "range_end"]);
    yield* backfillTimestampColumns(sql, "samples", ["start", "end"]);
    yield* backfillTimestampColumns(sql, "category_samples", ["start", "end"]);
    yield* backfillTimestampColumns(sql, "workouts", ["start", "end"]);
    yield* backfillTimestampColumns(sql, "sleep", ["start", "end"]);

    yield* executeStatements(sql, [
      "DROP INDEX IF EXISTS imports_source_range_idx",
      "DROP INDEX IF EXISTS samples_source_type_interval_idx",
      "DROP INDEX IF EXISTS category_samples_source_type_value_interval_idx",
      "DROP INDEX IF EXISTS workouts_source_activity_interval_idx",
      "DROP INDEX IF EXISTS sleep_source_value_interval_idx",
      `CREATE INDEX imports_source_range_idx
       ON imports (source_key, range_start_ms, range_end_ms, id)`,
      `CREATE INDEX samples_source_type_interval_idx
       ON samples (source_key, type, start_ms, end_ms)`,
      `CREATE INDEX category_samples_source_type_value_interval_idx
       ON category_samples (source_key, type, value, start_ms, end_ms)`,
      `CREATE INDEX workouts_source_activity_interval_idx
       ON workouts (source_key, activity_type, start_ms, end_ms)`,
      `CREATE INDEX sleep_source_value_interval_idx
       ON sleep (source_key, value, start_ms, end_ms)`,
    ]);
  });
}

function backfillTimestampColumns(
  sql: SqlClient.SqlClient,
  table: string,
  columns: ReadonlyArray<string>,
): Effect.Effect<void, DatabaseError | SqlError> {
  return Effect.gen(function* () {
    const rows = yield* sql.unsafe<Record<string, unknown>>(
      `SELECT id, ${columns.join(", ")} FROM ${table}`,
    );
    const updateSql = `UPDATE ${table} SET ${columns.map((column) => `${column}_ms = ?`).join(", ")} WHERE id = ?`;

    for (const row of rows) {
      const timestamps: Array<number> = [];
      for (const column of columns) {
        const rawValue = row[column];
        const value = typeof rawValue === "string" ? parseRfc3339(rawValue) : undefined;
        if (value === undefined) {
          return yield* new DatabaseError({
            message: `Cannot migrate invalid timestamp in ${table}.${column} for row ${String(row.id)}`,
          });
        }
        timestamps.push(value);
      }
      yield* sql.unsafe(updateSql, [...timestamps, row.id]);
    }
  });
}
