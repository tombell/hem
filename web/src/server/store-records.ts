import { Effect } from "effect";
import type { SqlClient } from "effect/sql";

import { parseIsoDate, parseRfc3339 } from "./date-time.ts";
import type {
  CategorySampleRow,
  DailyMetricRow,
  ImportMetadata,
  SampleRow,
  SleepRow,
  StoredSource,
  WorkoutRow,
} from "./schema.ts";
import { NotFoundError, QueryValidationError } from "./store-types.ts";
import type {
  CategorySamplesQueryInput,
  DailyMetricsQueryInput,
  ImportsQueryInput,
  PaginationInput,
  SamplesQueryInput,
  SleepQueryInput,
  SourcesQueryInput,
  WorkoutsQueryInput,
} from "./store-types.ts";

const DEFAULT_LIMIT = 500;
const MAX_LIMIT = 5000;

type CursorEndpoint =
  | "category-samples"
  | "daily-metrics"
  | "imports"
  | "samples"
  | "sleep"
  | "sources"
  | "workouts";

type CursorValue = number | string;

export type Mutable<T> = { -readonly [K in keyof T]: T[K] };

export interface ImportMetadataDbRow {
  readonly created_at: string;
  readonly generated_at: string;
  readonly id: number;
  readonly payload_hash: string;
  readonly range_calendar: string;
  readonly range_end: string;
  readonly range_kind: string;
  readonly range_start: string;
  readonly range_time_zone: string;
  readonly schema_version: number;
  readonly source_app: string | null;
  readonly source_bundle_identifier: string | null;
  readonly source_device_identifier: string | null;
  readonly source_device_name: string | null;
  readonly source_key: string;
  readonly updated_at: string;
}

interface PaginatedImportMetadataDbRow extends ImportMetadataDbRow {
  readonly range_start_ms: number;
}

interface RawImportDbRow extends ImportMetadataDbRow {
  readonly raw_json: string;
}

export interface SourceDbRow {
  readonly first_imported_at: string;
  readonly import_count: number;
  readonly last_imported_at: string;
  readonly latest_time_zone?: string;
  readonly source_app: string | null;
  readonly source_bundle_identifier: string | null;
  readonly source_device_identifier: string | null;
  readonly source_device_name: string | null;
  readonly source_key: string;
}

interface DailyMetricDbRow {
  readonly date: string;
  readonly id: number;
  readonly import_id: number;
  readonly metric: string;
  readonly source_key: string;
  readonly unit: string;
  readonly updated_at: string;
  readonly value: number;
}

interface SampleDbRow {
  readonly end: string;
  readonly external_id: string | null;
  readonly id: number;
  readonly import_id: number;
  readonly source_key: string;
  readonly start: string;
  readonly start_ms: number;
  readonly type: string;
  readonly unit: string;
  readonly updated_at: string;
  readonly value: number;
}

interface CategorySampleDbRow {
  readonly end: string;
  readonly external_id: string | null;
  readonly id: number;
  readonly import_id: number;
  readonly source_key: string;
  readonly start: string;
  readonly start_ms: number;
  readonly type: string;
  readonly updated_at: string;
  readonly value: string;
}

export interface WorkoutDbRow {
  readonly active_energy_unit: string | null;
  readonly active_energy_value: number | null;
  readonly activity_type: string;
  readonly distance_unit: string | null;
  readonly distance_value: number | null;
  readonly duration_unit: string | null;
  readonly duration_value: number | null;
  readonly end: string;
  readonly external_id: string | null;
  readonly id: number;
  readonly import_id: number;
  readonly source_key: string;
  readonly start: string;
  readonly start_ms: number;
  readonly updated_at: string;
  readonly workout_key: string;
}

interface SleepDbRow {
  readonly end: string;
  readonly end_ms?: number;
  readonly external_id: string | null;
  readonly id: number;
  readonly import_id: number;
  readonly source_key: string;
  readonly start: string;
  readonly start_ms: number;
  readonly updated_at: string;
  readonly value: string;
}

export function makeRecordQueries(sql: SqlClient.SqlClient) {
  const listSources = (input: SourcesQueryInput = {}) =>
    Effect.gen(function* () {
      const pagination = yield* parsePagination(input, "sources", ["string"]);
      const cursorClause = pagination.cursor ? "WHERE source_key > ?" : "";
      const cursorValues = pagination.cursor ?? [];

      const rows = yield* sql.unsafe<SourceDbRow>(
        `WITH source_stats AS (
            SELECT
              source_key,
              COUNT(*) AS import_count,
              MIN(created_at) AS first_imported_at,
              MAX(updated_at) AS last_imported_at
            FROM imports
            ${cursorClause}
            GROUP BY source_key
          )
          SELECT
            source_stats.source_key,
            latest.source_app,
            latest.source_bundle_identifier,
            latest.source_device_identifier,
            latest.source_device_name,
            source_stats.import_count,
            source_stats.first_imported_at,
            source_stats.last_imported_at
          FROM source_stats
          JOIN imports AS latest ON latest.id = (
            SELECT candidate.id
            FROM imports AS candidate
            WHERE candidate.source_key = source_stats.source_key
            ORDER BY candidate.updated_at DESC, candidate.id DESC
            LIMIT 1
          )
          ORDER BY source_stats.source_key ASC
          LIMIT ?`,
        [...cursorValues, pagination.limit + 1],
      );

      const { hasMore, nextCursor, page } = paginateRows(
        "sources",
        rows,
        pagination.limit,
        (row) => [row.source_key],
      );

      return {
        hasMore,
        nextCursor,
        sources: page.map((row) => ({
          firstImportedAt: row.first_imported_at,
          importCount: row.import_count,
          lastImportedAt: row.last_imported_at,
          source: mapStoredSource(row),
          sourceKey: row.source_key,
        })),
      };
    });

  const listImports = (input: ImportsQueryInput = {}) =>
    Effect.gen(function* () {
      const pagination = yield* parsePagination(input, "imports", ["number", "number"]);
      const built = yield* buildWhereClause({
        cursor: pagination.cursor,
        cursorSql: "(range_start_ms, id) < (?, ?)",
        end: input.end,
        exactFilters: [["source_key", input.sourceKey]],
        intervalColumns: ["range_start_ms", "range_end_ms"],
        start: input.start,
      });

      const rows = yield* sql.unsafe<PaginatedImportMetadataDbRow>(
        `SELECT
            id,
            schema_version,
            range_start,
            range_end,
            range_start_ms,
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
            created_at,
            updated_at
          FROM imports
          ${built.sql}
          ORDER BY range_start_ms DESC, id DESC
          LIMIT ?`,
        [...built.values, pagination.limit + 1],
      );

      const { hasMore, nextCursor, page } = paginateRows(
        "imports",
        rows,
        pagination.limit,
        (row) => [row.range_start_ms, row.id],
      );

      return {
        hasMore,
        imports: page.map(mapImportMetadata),
        nextCursor,
      };
    });

  const getImportPayload = (importId: number) =>
    Effect.gen(function* () {
      const rows = yield* sql.unsafe<RawImportDbRow>(
        `SELECT
            id,
            schema_version,
            range_start,
            range_end,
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
          FROM imports
          WHERE id = ?`,
        [importId],
      );
      const row = rows[0];
      if (!row) {
        return yield* new NotFoundError({ message: "Import not found" });
      }

      return {
        import: mapImportMetadata(row),
        payload: JSON.parse(row.raw_json) as unknown,
      };
    });

  const listDailyMetrics = (input: DailyMetricsQueryInput = {}) =>
    Effect.gen(function* () {
      const pagination = yield* parsePagination(input, "daily-metrics", [
        "string",
        "string",
        "number",
      ]);
      const built = yield* buildWhereClause({
        cursor: pagination.cursor,
        cursorSql: "(date, metric, id) > (?, ?, ?)",
        dateColumn: "date",
        endDate: input.endDate,
        exactFilters: [
          ["source_key", input.sourceKey],
          ["metric", input.metric],
        ],
        startDate: input.startDate,
      });

      const rows = yield* sql.unsafe<DailyMetricDbRow>(
        `SELECT
            id,
            source_key,
            date,
            metric,
            value,
            unit,
            import_id,
            updated_at
          FROM daily_metrics
          ${built.sql}
          ORDER BY date ASC, metric ASC, id ASC
          LIMIT ?`,
        [...built.values, pagination.limit + 1],
      );

      const { hasMore, nextCursor, page } = paginateRows(
        "daily-metrics",
        rows,
        pagination.limit,
        (row) => [row.date, row.metric, row.id],
      );

      return {
        dailyMetrics: page.map(mapDailyMetric),
        hasMore,
        nextCursor,
      };
    });

  const listSamples = (input: SamplesQueryInput = {}) =>
    Effect.gen(function* () {
      const pagination = yield* parsePagination(input, "samples", ["number", "string", "number"]);
      const built = yield* buildWhereClause({
        cursor: pagination.cursor,
        cursorSql: "(start_ms, type, id) > (?, ?, ?)",
        end: input.end,
        exactFilters: [
          ["source_key", input.sourceKey],
          ["type", input.type],
        ],
        intervalColumns: ["start_ms", "end_ms"],
        start: input.start,
      });

      const rows = yield* sql.unsafe<SampleDbRow>(
        `SELECT
            id,
            source_key,
            type,
            external_id,
            start,
            start_ms,
            end,
            value,
            unit,
            import_id,
            updated_at
          FROM samples
          ${built.sql}
          ORDER BY start_ms ASC, type ASC, id ASC
          LIMIT ?`,
        [...built.values, pagination.limit + 1],
      );

      const { hasMore, nextCursor, page } = paginateRows(
        "samples",
        rows,
        pagination.limit,
        (row) => [row.start_ms, row.type, row.id],
      );

      return {
        hasMore,
        nextCursor,
        samples: page.map(mapSample),
      };
    });

  const listCategorySamples = (input: CategorySamplesQueryInput = {}) =>
    Effect.gen(function* () {
      const pagination = yield* parsePagination(input, "category-samples", [
        "number",
        "string",
        "string",
        "number",
      ]);
      const built = yield* buildWhereClause({
        cursor: pagination.cursor,
        cursorSql: "(start_ms, type, value, id) > (?, ?, ?, ?)",
        end: input.end,
        exactFilters: [
          ["source_key", input.sourceKey],
          ["type", input.type],
          ["value", input.value],
        ],
        intervalColumns: ["start_ms", "end_ms"],
        start: input.start,
      });

      const rows = yield* sql.unsafe<CategorySampleDbRow>(
        `SELECT
            id,
            source_key,
            type,
            external_id,
            start,
            start_ms,
            end,
            value,
            import_id,
            updated_at
          FROM category_samples
          ${built.sql}
          ORDER BY start_ms ASC, type ASC, value ASC, id ASC
          LIMIT ?`,
        [...built.values, pagination.limit + 1],
      );

      const { hasMore, nextCursor, page } = paginateRows(
        "category-samples",
        rows,
        pagination.limit,
        (row) => [row.start_ms, row.type, row.value, row.id],
      );

      return {
        categorySamples: page.map(mapCategorySample),
        hasMore,
        nextCursor,
      };
    });

  const listWorkouts = (input: WorkoutsQueryInput = {}) =>
    Effect.gen(function* () {
      const pagination = yield* parsePagination(input, "workouts", ["number", "string", "number"]);
      const built = yield* buildWhereClause({
        cursor: pagination.cursor,
        cursorSql: "(start_ms, activity_type, id) > (?, ?, ?)",
        end: input.end,
        exactFilters: [
          ["source_key", input.sourceKey],
          ["activity_type", input.activityType],
        ],
        intervalColumns: ["start_ms", "end_ms"],
        start: input.start,
      });

      const rows = yield* sql.unsafe<WorkoutDbRow>(
        `SELECT
            id,
            source_key,
            workout_key,
            external_id,
            activity_type,
            start,
            start_ms,
            end,
            duration_value,
            duration_unit,
            active_energy_value,
            active_energy_unit,
            distance_value,
            distance_unit,
            import_id,
            updated_at
          FROM workouts
          ${built.sql}
          ORDER BY start_ms ASC, activity_type ASC, id ASC
          LIMIT ?`,
        [...built.values, pagination.limit + 1],
      );

      const { hasMore, nextCursor, page } = paginateRows(
        "workouts",
        rows,
        pagination.limit,
        (row) => [row.start_ms, row.activity_type, row.id],
      );

      return {
        hasMore,
        nextCursor,
        workouts: page.map(mapWorkout),
      };
    });

  const listSleep = (input: SleepQueryInput = {}) =>
    Effect.gen(function* () {
      const pagination = yield* parsePagination(input, "sleep", ["number", "string", "number"]);
      const built = yield* buildWhereClause({
        cursor: pagination.cursor,
        cursorSql: "(start_ms, value, id) > (?, ?, ?)",
        end: input.end,
        exactFilters: [
          ["source_key", input.sourceKey],
          ["value", input.value],
        ],
        intervalColumns: ["start_ms", "end_ms"],
        start: input.start,
      });

      const rows = yield* sql.unsafe<SleepDbRow>(
        `SELECT
            id,
            source_key,
            external_id,
            start,
            start_ms,
            end,
            value,
            import_id,
            updated_at
          FROM sleep
          ${built.sql}
          ORDER BY start_ms ASC, value ASC, id ASC
          LIMIT ?`,
        [...built.values, pagination.limit + 1],
      );

      const { hasMore, nextCursor, page } = paginateRows("sleep", rows, pagination.limit, (row) => [
        row.start_ms,
        row.value,
        row.id,
      ]);

      return {
        hasMore,
        nextCursor,
        sleep: page.map(mapSleep),
      };
    });
  return {
    getImportPayload,
    listCategorySamples,
    listDailyMetrics,
    listImports,
    listSamples,
    listSleep,
    listSources,
    listWorkouts,
  };
}

function parsePagination(
  input: PaginationInput,
  endpoint: CursorEndpoint,
  valueTypes: ReadonlyArray<"number" | "string">,
): Effect.Effect<
  { readonly cursor: Array<CursorValue> | undefined; readonly limit: number },
  QueryValidationError
> {
  return Effect.gen(function* () {
    const maxLimit = input.maxLimit ?? MAX_LIMIT;
    const defaultLimit = Math.min(input.defaultLimit ?? DEFAULT_LIMIT, maxLimit);
    let limit = defaultLimit;

    if (input.limit !== undefined) {
      if (!Number.isSafeInteger(input.limit) || input.limit <= 0 || input.limit > maxLimit) {
        return yield* new QueryValidationError({
          message: `limit must be between 1 and ${maxLimit}`,
        });
      }
      limit = input.limit;
    }

    if (input.cursor === undefined) {
      return { cursor: undefined, limit };
    }

    const decoded = decodeCursor(input.cursor, endpoint, valueTypes);
    if (!decoded) {
      return yield* new QueryValidationError({
        message: "cursor is invalid for this endpoint",
      });
    }

    return { cursor: decoded, limit };
  });
}

function decodeCursor(
  rawCursor: string,
  endpoint: CursorEndpoint,
  valueTypes: ReadonlyArray<"number" | "string">,
): Array<CursorValue> | undefined {
  try {
    const decoded = JSON.parse(Buffer.from(rawCursor, "base64url").toString("utf8")) as unknown;
    if (
      typeof decoded !== "object" ||
      decoded === null ||
      !("endpoint" in decoded) ||
      decoded.endpoint !== endpoint ||
      !("version" in decoded) ||
      decoded.version !== 1 ||
      !("values" in decoded) ||
      !Array.isArray(decoded.values) ||
      decoded.values.length !== valueTypes.length
    ) {
      return undefined;
    }

    const cursor: Array<CursorValue> = [];
    for (const [index, value] of decoded.values.entries()) {
      if (
        typeof value !== valueTypes[index] ||
        (typeof value !== "string" && (typeof value !== "number" || !Number.isFinite(value)))
      ) {
        return undefined;
      }
      cursor.push(value);
    }

    return cursor;
  } catch {
    return undefined;
  }
}

export function buildWhereClause(options: {
  readonly cursor: Array<CursorValue> | undefined;
  readonly cursorSql: string;
  readonly dateColumn?: string;
  readonly end?: string | undefined;
  readonly endDate?: string | undefined;
  readonly exactFilters: ReadonlyArray<readonly [column: string, value: string | undefined]>;
  readonly intervalColumns?: readonly [startColumn: string, endColumn: string];
  readonly start?: string | undefined;
  readonly startDate?: string | undefined;
}): Effect.Effect<{ readonly sql: string; readonly values: Array<unknown> }, QueryValidationError> {
  return Effect.gen(function* () {
    const clauses = ["1 = 1"];
    const values: Array<unknown> = [];

    for (const [column, value] of options.exactFilters) {
      if (value !== undefined && value.trim() !== "") {
        clauses.push(`${column} = ?`);
        values.push(value);
      }
    }

    if (options.dateColumn) {
      if (options.startDate !== undefined) {
        if (!parseIsoDate(options.startDate)) {
          return yield* new QueryValidationError({ message: "startDate must be YYYY-MM-DD" });
        }
        clauses.push(`${options.dateColumn} >= ?`);
        values.push(options.startDate);
      }
      if (options.endDate !== undefined) {
        if (!parseIsoDate(options.endDate)) {
          return yield* new QueryValidationError({ message: "endDate must be YYYY-MM-DD" });
        }
        clauses.push(`${options.dateColumn} <= ?`);
        values.push(options.endDate);
      }
    }

    if (options.intervalColumns) {
      const [startColumn, endColumn] = options.intervalColumns;
      if (options.start !== undefined) {
        const startMs = parseRfc3339(options.start);
        if (startMs === undefined) {
          return yield* new QueryValidationError({
            message: "start must be an RFC 3339 timestamp",
          });
        }
        clauses.push(`${endColumn} > ?`);
        values.push(startMs);
      }
      if (options.end !== undefined) {
        const endMs = parseRfc3339(options.end);
        if (endMs === undefined) {
          return yield* new QueryValidationError({
            message: "end must be an RFC 3339 timestamp",
          });
        }
        clauses.push(`${startColumn} < ?`);
        values.push(endMs);
      }
    }

    if (options.cursor) {
      clauses.push(options.cursorSql);
      values.push(...options.cursor);
    }

    return { sql: `WHERE ${clauses.join(" AND ")}`, values };
  });
}

function paginateRows<Row>(
  endpoint: CursorEndpoint,
  rows: ReadonlyArray<Row>,
  limit: number,
  cursorValues: (row: Row) => Array<CursorValue>,
) {
  const page = rows.slice(0, limit);
  const hasMore = rows.length > limit;
  const lastRow = page.at(-1);
  const nextCursor =
    hasMore && lastRow
      ? Buffer.from(
          JSON.stringify({ endpoint, values: cursorValues(lastRow), version: 1 }),
        ).toString("base64url")
      : null;

  return { hasMore, nextCursor, page };
}
export function mapStoredSource(
  row: Pick<
    ImportMetadataDbRow,
    "source_app" | "source_bundle_identifier" | "source_device_identifier" | "source_device_name"
  >,
): StoredSource {
  const source: Mutable<StoredSource> = {};
  if (row.source_app !== null) {
    source.app = row.source_app;
  }
  if (row.source_bundle_identifier !== null) {
    source.bundleIdentifier = row.source_bundle_identifier;
  }
  if (row.source_device_identifier !== null) {
    source.deviceIdentifier = row.source_device_identifier;
  }
  if (row.source_device_name !== null) {
    source.deviceName = row.source_device_name;
  }
  return source;
}

function mapImportMetadata(row: ImportMetadataDbRow): ImportMetadata {
  return {
    createdAt: row.created_at,
    generatedAt: row.generated_at,
    id: row.id,
    payloadHash: row.payload_hash,
    range: {
      calendar: row.range_calendar,
      end: row.range_end,
      kind: row.range_kind,
      start: row.range_start,
      timeZone: row.range_time_zone,
    },
    schemaVersion: row.schema_version,
    source: mapStoredSource(row),
    sourceKey: row.source_key,
    updatedAt: row.updated_at,
  };
}

function mapDailyMetric(row: DailyMetricDbRow): DailyMetricRow {
  return {
    date: row.date,
    id: row.id,
    importId: row.import_id,
    metric: row.metric,
    sourceKey: row.source_key,
    unit: row.unit,
    updatedAt: row.updated_at,
    value: row.value,
  };
}

function mapSample(row: SampleDbRow): SampleRow {
  return {
    end: row.end,
    externalId: row.external_id,
    id: row.id,
    importId: row.import_id,
    sourceKey: row.source_key,
    start: row.start,
    type: row.type,
    unit: row.unit,
    updatedAt: row.updated_at,
    value: row.value,
  };
}

function mapCategorySample(row: CategorySampleDbRow): CategorySampleRow {
  return {
    end: row.end,
    externalId: row.external_id,
    id: row.id,
    importId: row.import_id,
    sourceKey: row.source_key,
    start: row.start,
    type: row.type,
    updatedAt: row.updated_at,
    value: row.value,
  };
}

function mapWorkout(row: WorkoutDbRow): WorkoutRow {
  return {
    activeEnergy: mapNullableQuantity(row.active_energy_value, row.active_energy_unit),
    activityType: row.activity_type,
    distance: mapNullableQuantity(row.distance_value, row.distance_unit),
    duration: mapNullableQuantity(row.duration_value, row.duration_unit),
    end: row.end,
    externalId: row.external_id,
    id: row.id,
    importId: row.import_id,
    sourceKey: row.source_key,
    start: row.start,
    updatedAt: row.updated_at,
    workoutKey: row.workout_key,
  };
}

function mapSleep(row: SleepDbRow): SleepRow {
  return {
    end: row.end,
    externalId: row.external_id,
    id: row.id,
    importId: row.import_id,
    sourceKey: row.source_key,
    start: row.start,
    updatedAt: row.updated_at,
    value: row.value,
  };
}

function mapNullableQuantity(
  value: number | null,
  unit: string | null,
): { readonly unit: string; readonly value: number } | null {
  if (value === null || unit === null) {
    return null;
  }
  return { unit, value };
}
