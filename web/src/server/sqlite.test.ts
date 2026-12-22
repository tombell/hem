import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { afterEach, describe, expect, test } from "vitest";

import {
  LATEST_DATABASE_VERSION,
  databaseLayer,
  migrateDatabase,
  readDatabaseVersion,
} from "./sqlite.ts";
import type { DatabaseLayerOptions } from "./sqlite.ts";

let temporaryDirectory: string | undefined;

afterEach(() => {
  if (temporaryDirectory) {
    rmSync(temporaryDirectory, { force: true, recursive: true });
  }
  temporaryDirectory = undefined;
});

function withDatabase<A, E>(
  options: DatabaseLayerOptions,
  effect: Effect.Effect<A, E, SqlClient.SqlClient>,
): Promise<A> {
  return Effect.runPromise(effect.pipe(Effect.provide(Layer.fresh(databaseLayer(options)))));
}

function databaseError(options: DatabaseLayerOptions): Promise<string> {
  return Effect.runPromise(
    Effect.void.pipe(
      Effect.provide(Layer.fresh(databaseLayer(options))),
      Effect.flip,
      Effect.map((error) => error.message),
    ),
  );
}

describe("database layer", () => {
  test("creates a new database at the latest version", async () => {
    const filename = temporaryDatabasePath("nested/dir");
    const tables = await withDatabase(
      { filename },
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        expect(yield* readDatabaseVersion()).toBe(LATEST_DATABASE_VERSION);
        return yield* sql<{ readonly name: string }>`
          SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
          ORDER BY name
        `;
      }),
    );

    expect(tables.map((table) => table.name)).toEqual([
      "category_samples",
      "daily_metrics",
      "imports",
      "samples",
      "sleep",
      "workouts",
    ]);
  });

  test("preserves and normalizes data while adopting an unversioned database", async () => {
    const filename = temporaryDatabasePath();
    await withDatabase(
      { filename, migrate: false },
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* migrateDatabase(1);
        yield* insertLegacyImport("2026-06-15T00:00:00+01:00");
        yield* sql.unsafe("PRAGMA user_version = 0");
      }),
    );

    const rows = await withDatabase(
      { filename },
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        expect(yield* readDatabaseVersion()).toBe(LATEST_DATABASE_VERSION);
        return yield* sql`SELECT range_start, range_start_ms FROM imports`;
      }),
    );

    expect(rows).toEqual([
      {
        range_start: "2026-06-15T00:00:00+01:00",
        range_start_ms: Date.parse("2026-06-15T00:00:00+01:00"),
      },
    ]);
  });

  test("keeps rows, IDs and indexes when allowing simultaneous records", async () => {
    const filename = temporaryDatabasePath();
    const readRows = Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const rows: Record<string, unknown> = {};
      for (const table of ["samples", "category_samples", "sleep"]) {
        rows[table] = yield* sql.unsafe(`SELECT * FROM ${table} ORDER BY id`);
      }
      return rows;
    });
    const readIndexes = Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const rows = yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%'
      `;
      return rows.map((row) => row.name);
    });

    const before = await withDatabase(
      { filename, migrate: false },
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* migrateDatabase(5);
        yield* insertLegacyImport("2026-06-15T00:00:00+01:00");
        const shared = `'Test iPhone', '2026-06-16T00:00:00Z', '2026-06-16T00:01:00Z',
          1781568000000, 1781568060000, 1, 'created', 'updated'`;
        const sharedColumns =
          "source_key, start, end, start_ms, end_ms, import_id, created_at, updated_at";
        yield* sql.unsafe(`INSERT INTO samples (${sharedColumns}, id, type, value, unit, external_id)
          VALUES (${shared}, 7, 'heartRate', 60.5, 'count/min', 'sample-1'),
                 (${shared}, 9, 'bodyMass', 70, 'kg', NULL)`);
        yield* sql.unsafe(`INSERT INTO category_samples (${sharedColumns}, id, type, value, external_id)
          VALUES (${shared}, 3, 'mindfulSession', 'done', 'category-1')`);
        yield* sql.unsafe(`INSERT INTO sleep (${sharedColumns}, id, value, external_id)
          VALUES (${shared}, 5, 'asleepCore', NULL)`);
        return { indexes: yield* readIndexes, rows: yield* readRows };
      }),
    );
    const after = await withDatabase(
      { filename },
      Effect.gen(function* () {
        return { indexes: yield* readIndexes, rows: yield* readRows };
      }),
    );

    expect(after.rows).toEqual(before.rows);
    expect(after.indexes).toEqual(expect.arrayContaining(before.indexes));
  });

  test("rolls back normalization when legacy timestamps are invalid", async () => {
    const filename = temporaryDatabasePath();
    await withDatabase(
      { filename, migrate: false },
      Effect.gen(function* () {
        yield* migrateDatabase(1);
        yield* insertLegacyImport("not-a-timestamp");
      }),
    );

    expect(await databaseError({ filename })).toBe(
      "Cannot migrate invalid timestamp in imports.range_start for row 1",
    );

    const columns = await withDatabase(
      { filename, migrate: false },
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        expect(yield* readDatabaseVersion()).toBe(1);
        return yield* sql<{ readonly name: string }>`PRAGMA table_info(imports)`;
      }),
    );
    expect(columns.map((column) => column.name)).not.toContain("range_start_ms");
  });

  test("rejects databases created by a newer application version", async () => {
    const filename = temporaryDatabasePath();
    await setVersion(filename, LATEST_DATABASE_VERSION + 1);

    const message = `Database version ${LATEST_DATABASE_VERSION + 1} is newer than supported version ${LATEST_DATABASE_VERSION}`;
    expect(await databaseError({ filename })).toBe(message);
    expect(await databaseError({ filename, readonly: true })).toBe(message);
  });

  test("read-only mode refuses an unmigrated database without changing it", async () => {
    const filename = temporaryDatabasePath();
    await setVersion(filename, 0);

    expect(await databaseError({ filename, readonly: true })).toContain(
      "start Hem Web once to migrate it",
    );
    expect(await withDatabase({ filename, migrate: false }, readDatabaseVersion())).toBe(0);
  });

  test("read-only mode opens a migrated database and rejects writes", async () => {
    const filename = temporaryDatabasePath();
    await withDatabase({ filename }, Effect.void);

    const writeError = await withDatabase(
      { filename, readonly: true },
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        expect(yield* readDatabaseVersion()).toBe(LATEST_DATABASE_VERSION);
        return yield* Effect.flip(sql.unsafe("PRAGMA user_version = 1"));
      }),
    );
    expect(writeError._tag).toBe("SqlError");
    expect(await withDatabase({ filename, migrate: false }, readDatabaseVersion())).toBe(
      LATEST_DATABASE_VERSION,
    );
  });
});

function setVersion(filename: string, version: number): Promise<void> {
  return withDatabase(
    { filename, migrate: false },
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql.unsafe(`PRAGMA user_version = ${version}`);
    }),
  );
}

function insertLegacyImport(rangeStart: string) {
  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql.unsafe(
      `INSERT INTO imports (
        schema_version, range_start, range_end, range_kind, range_calendar, range_time_zone,
        source_key, generated_at, payload_hash, raw_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        1,
        rangeStart,
        "2026-06-22T00:00:00+01:00",
        "custom",
        "gregorian",
        "Europe/London",
        "Test iPhone",
        "2026-06-24T10:15:00+01:00",
        "hash",
        "{}",
        "2026-06-24T09:15:00.000Z",
        "2026-06-24T09:15:00.000Z",
      ],
    );
  });
}

function temporaryDatabasePath(subdirectory = ""): string {
  temporaryDirectory ??= mkdtempSync(join(tmpdir(), "hem-web-sqlite-test-"));
  return join(temporaryDirectory, subdirectory, "hem.sqlite");
}
