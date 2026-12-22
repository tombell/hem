import { createHash } from "node:crypto";

import { Effect } from "effect";
import type { SqlClient } from "effect/sql";
import type { SqlError } from "effect/sql/SqlError";

import { requireEpochMilliseconds } from "./date-time.ts";
import { getSourceKey, isQuantityValue } from "./schema.ts";
import type { HealthPayload, ImportCounts } from "./schema.ts";
import type { ImportResult } from "./store-types.ts";

interface ExistingImportRow {
  readonly id: number;
  readonly payload_hash: string;
}

export function makeImportPayload(sql: SqlClient.SqlClient) {
  return (payload: HealthPayload, rawJson: string): Effect.Effect<ImportResult, SqlError> => {
    const payloadHash = sha256Hex(stableStringify(payload));
    const sourceKey = getSourceKey(payload);
    const counts = countPayloadFacts(payload);

    return sql.withTransaction(
      Effect.gen(function* () {
        const existingRows = yield* sql.unsafe<ExistingImportRow>(
          `SELECT id, payload_hash
             FROM imports
             WHERE schema_version = ?
               AND range_start = ?
               AND range_end = ?
               AND source_key = ?`,
          [payload.schemaVersion, payload.range.start, payload.range.end, sourceKey],
        );
        const existing = existingRows[0];

        if (existing && existing.payload_hash === payloadHash) {
          return {
            counts,
            importId: existing.id,
            payloadHash,
            sourceKey,
            status: "duplicate" as const,
          };
        }

        const now = new Date().toISOString();
        let importId: number;
        if (existing) {
          importId = existing.id;
          yield* replaceImport(sql, importId, payload, payloadHash, rawJson, now);
        } else {
          importId = yield* createImport(sql, payload, sourceKey, payloadHash, rawJson, now);
        }

        yield* insertNormalizedFacts(sql, importId, sourceKey, payload, now);

        return {
          counts,
          importId,
          payloadHash,
          sourceKey,
          status: existing ? ("replaced" as const) : ("created" as const),
        };
      }),
    );
  };
}

function createImport(
  sql: SqlClient.SqlClient,
  payload: HealthPayload,
  sourceKey: string,
  payloadHash: string,
  rawJson: string,
  now: string,
): Effect.Effect<number, SqlError> {
  return sql
    .unsafe<{ readonly id: number }>(
      `INSERT INTO imports (
        schema_version,
        range_start,
        range_end,
        range_start_ms,
        range_end_ms,
        range_kind,
        range_calendar,
        range_time_zone,
        source_key,
        source_app,
        source_bundle_identifier,
        source_device_identifier,
        source_device_name,
        generated_at,
        payload_hash,
        raw_json,
        created_at,
        updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      RETURNING id`,
      [
        payload.schemaVersion,
        payload.range.start,
        payload.range.end,
        requireEpochMilliseconds(payload.range.start),
        requireEpochMilliseconds(payload.range.end),
        payload.range.kind,
        payload.range.calendar,
        payload.range.timeZone,
        sourceKey,
        payload.source.app ?? null,
        payload.source.bundleIdentifier ?? null,
        payload.source.deviceIdentifier ?? null,
        payload.source.deviceName ?? null,
        payload.generatedAt,
        payloadHash,
        rawJson,
        now,
        now,
      ],
    )
    .pipe(Effect.map((rows) => Number(rows[0].id)));
}

function replaceImport(
  sql: SqlClient.SqlClient,
  importId: number,
  payload: HealthPayload,
  payloadHash: string,
  rawJson: string,
  now: string,
): Effect.Effect<void, SqlError> {
  return sql
    .unsafe(
      `UPDATE imports
       SET
         range_kind = ?,
         range_calendar = ?,
         range_time_zone = ?,
         source_app = ?,
         source_bundle_identifier = ?,
         source_device_identifier = ?,
         source_device_name = ?,
         generated_at = ?,
         payload_hash = ?,
         raw_json = ?,
         updated_at = ?
       WHERE id = ?`,
      [
        payload.range.kind,
        payload.range.calendar,
        payload.range.timeZone,
        payload.source.app ?? null,
        payload.source.bundleIdentifier ?? null,
        payload.source.deviceIdentifier ?? null,
        payload.source.deviceName ?? null,
        payload.generatedAt,
        payloadHash,
        rawJson,
        now,
        importId,
      ],
    )
    .pipe(Effect.asVoid);
}

type SqlValue = number | string | null;

/** Columns that identify the same record when one of the copies has no external ID. */
const RECORD_IDENTITY_COLUMNS = {
  category_samples: ["type", "start_ms", "end_ms", "value"],
  samples: ["type", "start_ms", "end_ms", "unit", "value"],
  sleep: ["start_ms", "end_ms", "value"],
} as const;

/**
 * Matches a record against stored rows that may have been imported without its external ID.
 *
 * A record with an ID gives that ID to a matching row that has none, so the upsert updates it. A
 * record without an ID is already stored when a matching row has one, and must not be inserted.
 */
function reconcileExternalId(
  sql: SqlClient.SqlClient,
  table: keyof typeof RECORD_IDENTITY_COLUMNS,
  sourceKey: string,
  externalId: string | undefined,
  identity: ReadonlyArray<SqlValue>,
): Effect.Effect<{ readonly alreadyStored: boolean }, SqlError> {
  const matches = ["source_key", ...RECORD_IDENTITY_COLUMNS[table]]
    .map((column) => `${column} = ?`)
    .join(" AND ");

  if (externalId === undefined) {
    return sql
      .unsafe(`SELECT id FROM ${table} WHERE ${matches} AND external_id IS NOT NULL LIMIT 1`, [
        sourceKey,
        ...identity,
      ])
      .pipe(Effect.map((rows) => ({ alreadyStored: rows.length > 0 })));
  }

  return sql
    .unsafe(
      `UPDATE ${table}
       SET external_id = ?
       WHERE id = (SELECT id FROM ${table} WHERE ${matches} AND external_id IS NULL LIMIT 1)
         AND NOT EXISTS (SELECT 1 FROM ${table} WHERE source_key = ? AND external_id = ?)`,
      [externalId, sourceKey, ...identity, sourceKey, externalId],
    )
    .pipe(Effect.as({ alreadyStored: false }));
}

const UPSERT_DAILY_METRIC_SQL = `
  INSERT INTO daily_metrics (
    source_key, date, metric, value, unit, import_id, created_at, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT (source_key, date, metric)
  DO UPDATE SET
    value = excluded.value,
    unit = excluded.unit,
    import_id = excluded.import_id,
    updated_at = excluded.updated_at
`;

const UPSERT_SAMPLE_SQL = `
  INSERT INTO samples (
    source_key, type, external_id, start, end, start_ms, end_ms, value, unit, import_id, created_at, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT (source_key, external_id) WHERE external_id IS NOT NULL
  DO UPDATE SET
    type = excluded.type,
    start = excluded.start,
    end = excluded.end,
    start_ms = excluded.start_ms,
    end_ms = excluded.end_ms,
    value = excluded.value,
    unit = excluded.unit,
    import_id = excluded.import_id,
    updated_at = excluded.updated_at
  ON CONFLICT (source_key, type, start, end, unit) WHERE external_id IS NULL
  DO UPDATE SET
    value = excluded.value,
    import_id = excluded.import_id,
    updated_at = excluded.updated_at
`;

const UPSERT_CATEGORY_SAMPLE_SQL = `
  INSERT INTO category_samples (
    source_key, type, external_id, start, end, start_ms, end_ms, value, import_id, created_at, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT (source_key, external_id) WHERE external_id IS NOT NULL
  DO UPDATE SET
    type = excluded.type,
    start = excluded.start,
    end = excluded.end,
    start_ms = excluded.start_ms,
    end_ms = excluded.end_ms,
    value = excluded.value,
    import_id = excluded.import_id,
    updated_at = excluded.updated_at
  ON CONFLICT (source_key, type, start, end, value) WHERE external_id IS NULL
  DO UPDATE SET
    import_id = excluded.import_id,
    updated_at = excluded.updated_at
`;

const UPSERT_WORKOUT_SQL = `
  INSERT INTO workouts (
    source_key, workout_key, external_id, activity_type, start, end, start_ms, end_ms,
    duration_value, duration_unit, active_energy_value, active_energy_unit,
    distance_value, distance_unit, import_id, created_at, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT (source_key, workout_key)
  DO UPDATE SET
    external_id = excluded.external_id,
    activity_type = excluded.activity_type,
    start = excluded.start,
    end = excluded.end,
    start_ms = excluded.start_ms,
    end_ms = excluded.end_ms,
    duration_value = excluded.duration_value,
    duration_unit = excluded.duration_unit,
    active_energy_value = excluded.active_energy_value,
    active_energy_unit = excluded.active_energy_unit,
    distance_value = excluded.distance_value,
    distance_unit = excluded.distance_unit,
    import_id = excluded.import_id,
    updated_at = excluded.updated_at
`;

const UPSERT_SLEEP_SQL = `
  INSERT INTO sleep (
    source_key, external_id, start, end, start_ms, end_ms, value, import_id, created_at, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT (source_key, external_id) WHERE external_id IS NOT NULL
  DO UPDATE SET
    start = excluded.start,
    end = excluded.end,
    start_ms = excluded.start_ms,
    end_ms = excluded.end_ms,
    value = excluded.value,
    import_id = excluded.import_id,
    updated_at = excluded.updated_at
  ON CONFLICT (source_key, start, end, value) WHERE external_id IS NULL
  DO UPDATE SET
    import_id = excluded.import_id,
    updated_at = excluded.updated_at
`;

function insertNormalizedFacts(
  sql: SqlClient.SqlClient,
  importId: number,
  sourceKey: string,
  payload: HealthPayload,
  now: string,
): Effect.Effect<void, SqlError> {
  return Effect.gen(function* () {
    for (const categorySample of payload.categorySamples) {
      const startMs = requireEpochMilliseconds(categorySample.start);
      const endMs = requireEpochMilliseconds(categorySample.end);
      const { alreadyStored } = yield* reconcileExternalId(
        sql,
        "category_samples",
        sourceKey,
        categorySample.id,
        [categorySample.type, startMs, endMs, categorySample.value],
      );
      if (alreadyStored) {
        continue;
      }
      yield* sql.unsafe(UPSERT_CATEGORY_SAMPLE_SQL, [
        sourceKey,
        categorySample.type,
        categorySample.id ?? null,
        categorySample.start,
        categorySample.end,
        startMs,
        endMs,
        categorySample.value,
        importId,
        now,
        now,
      ]);
    }

    for (const dailyMetric of payload.dailyMetrics) {
      const date = dailyMetric.date;
      if (typeof date !== "string") {
        continue;
      }
      for (const [metric, quantity] of Object.entries(dailyMetric)) {
        if (metric === "date" || !isQuantityValue(quantity)) {
          continue;
        }
        yield* sql.unsafe(UPSERT_DAILY_METRIC_SQL, [
          sourceKey,
          date,
          metric,
          quantity.value,
          quantity.unit,
          importId,
          now,
          now,
        ]);
      }
    }

    for (const sample of payload.samples) {
      const startMs = requireEpochMilliseconds(sample.start);
      const endMs = requireEpochMilliseconds(sample.end);
      const { alreadyStored } = yield* reconcileExternalId(sql, "samples", sourceKey, sample.id, [
        sample.type,
        startMs,
        endMs,
        sample.unit,
        sample.value,
      ]);
      if (alreadyStored) {
        continue;
      }
      yield* sql.unsafe(UPSERT_SAMPLE_SQL, [
        sourceKey,
        sample.type,
        sample.id ?? null,
        sample.start,
        sample.end,
        startMs,
        endMs,
        sample.value,
        sample.unit,
        importId,
        now,
        now,
      ]);
    }

    for (const workout of payload.workouts) {
      const workoutKey =
        workout.id?.trim() || `${workout.activityType}:${workout.start}:${workout.end}`;
      yield* sql.unsafe(UPSERT_WORKOUT_SQL, [
        sourceKey,
        workoutKey,
        workout.id ?? null,
        workout.activityType,
        workout.start,
        workout.end,
        requireEpochMilliseconds(workout.start),
        requireEpochMilliseconds(workout.end),
        workout.duration?.value ?? null,
        workout.duration?.unit ?? null,
        workout.activeEnergy?.value ?? null,
        workout.activeEnergy?.unit ?? null,
        workout.distance?.value ?? null,
        workout.distance?.unit ?? null,
        importId,
        now,
        now,
      ]);
    }

    for (const sleep of payload.sleep) {
      const startMs = requireEpochMilliseconds(sleep.start);
      const endMs = requireEpochMilliseconds(sleep.end);
      const { alreadyStored } = yield* reconcileExternalId(sql, "sleep", sourceKey, sleep.id, [
        startMs,
        endMs,
        sleep.value,
      ]);
      if (alreadyStored) {
        continue;
      }
      yield* sql.unsafe(UPSERT_SLEEP_SQL, [
        sourceKey,
        sleep.id ?? null,
        sleep.start,
        sleep.end,
        startMs,
        endMs,
        sleep.value,
        importId,
        now,
        now,
      ]);
    }
  });
}

function countPayloadFacts(payload: HealthPayload): ImportCounts {
  const dailyMetrics = payload.dailyMetrics.reduce(
    (count, dailyMetric) => count + Object.values(dailyMetric).filter(isQuantityValue).length,
    0,
  );

  return {
    categorySamples: payload.categorySamples.length,
    dailyMetrics,
    samples: payload.samples.length,
    sleep: payload.sleep.length,
    workouts: payload.workouts.length,
  };
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }

  const entries: Array<[string, unknown]> = Object.entries(value);
  return `{${entries
    .filter(([, entry]) => entry !== undefined)
    // Compare UTF-16 code units, as the default sort does, to keep hashes stable.
    .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`)
    .join(",")}}`;
}
