import { Effect } from "effect";
import type { SqlClient } from "effect/sql";
import type { SqlError } from "effect/sql/SqlError";

import { parseIsoDate } from "./date-time.ts";
import type {
  DailyMetricsSummary,
  DataCatalog,
  SamplesSummary,
  SleepSummary,
  WorkoutSummary,
} from "./schema.ts";
import { buildWhereClause, mapStoredSource } from "./store-records.ts";
import type { Mutable, SourceDbRow, WorkoutDbRow } from "./store-records.ts";
import { QueryValidationError } from "./store-types.ts";
import type {
  DailyMetricsSummaryInput,
  SamplesSummaryInput,
  SleepSummaryInput,
  StoreQueryError,
  WorkoutSummaryInput,
} from "./store-types.ts";

const MAX_SUMMARY_DAYS = 366;
const DAY_MS = 86_400_000;
const TWELVE_HOURS_MS = 12 * 3_600_000;

const MULTIPLE_SOURCES_WARNING =
  "Results include multiple export sources, which may contain overlapping data from different devices (such as iPhone and Apple Watch). Filter by a single sourceKey to avoid double-counting.";

export function makeAnalytics(sql: SqlClient.SqlClient) {
  const getDataCatalog = (): Effect.Effect<DataCatalog, SqlError> =>
    Effect.gen(function* () {
      const sourceRows = yield* sql.unsafe<SourceDbRow & { readonly latest_time_zone: string }>(
        `WITH source_stats AS (
            SELECT
              source_key,
              COUNT(*) AS import_count,
              MIN(created_at) AS first_imported_at,
              MAX(updated_at) AS last_imported_at
            FROM imports
            GROUP BY source_key
          )
          SELECT
            source_stats.source_key,
            latest.source_app,
            latest.source_bundle_identifier,
            latest.source_device_identifier,
            latest.source_device_name,
            latest.range_time_zone AS latest_time_zone,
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
          ORDER BY source_stats.source_key ASC`,
      );

      const dailyDateBounds = yield* sql.unsafe<{
        readonly max_date: string;
        readonly min_date: string;
        readonly source_key: string;
      }>(
        `SELECT source_key, MIN(date) AS min_date, MAX(date) AS max_date
           FROM daily_metrics
           GROUP BY source_key`,
      );

      const dailyMetricPairs = yield* sql.unsafe<{
        readonly metric: string;
        readonly source_key: string;
        readonly unit: string;
      }>(
        `SELECT DISTINCT source_key, metric, unit
           FROM daily_metrics
           ORDER BY source_key ASC, metric ASC, unit ASC`,
      );

      const samplePairs = yield* sql.unsafe<{
        readonly source_key: string;
        readonly type: string;
        readonly unit: string;
      }>(
        `SELECT DISTINCT source_key, type, unit
           FROM samples
           ORDER BY source_key ASC, type ASC, unit ASC`,
      );

      const categoryTypes = yield* sql.unsafe<{
        readonly source_key: string;
        readonly type: string;
      }>(
        `SELECT DISTINCT source_key, type
           FROM category_samples
           ORDER BY source_key ASC, type ASC`,
      );

      const workoutTypes = yield* sql.unsafe<{
        readonly activity_type: string;
        readonly source_key: string;
      }>(
        `SELECT DISTINCT source_key, activity_type
           FROM workouts
           ORDER BY source_key ASC, activity_type ASC`,
      );

      const sleepStages = yield* sql.unsafe<{
        readonly source_key: string;
        readonly value: string;
      }>(
        `SELECT DISTINCT source_key, value
           FROM sleep
           ORDER BY source_key ASC, value ASC`,
      );

      const boundsBySource = new Map(
        dailyDateBounds.map((row) => [
          row.source_key,
          { maxDate: row.max_date, minDate: row.min_date },
        ]),
      );

      const sources = sourceRows.map((row) => ({
        categorySampleTypes: categoryTypes
          .filter((item) => item.source_key === row.source_key)
          .map((item) => item.type),
        dailyMetrics: dailyMetricPairs
          .filter((item) => item.source_key === row.source_key)
          .map((item) => ({ name: item.metric, unit: item.unit })),
        dailyMetricsDateRange: boundsBySource.get(row.source_key) ?? null,
        firstImportedAt: row.first_imported_at,
        importCount: row.import_count,
        lastImportedAt: row.last_imported_at,
        latestTimeZone: row.latest_time_zone,
        sampleTypes: samplePairs
          .filter((item) => item.source_key === row.source_key)
          .map((item) => ({ name: item.type, unit: item.unit })),
        sleepStages: sleepStages
          .filter((item) => item.source_key === row.source_key)
          .map((item) => item.value),
        source: mapStoredSource(row),
        sourceKey: row.source_key,
        workoutActivityTypes: workoutTypes
          .filter((item) => item.source_key === row.source_key)
          .map((item) => item.activity_type),
      }));

      return {
        multipleSourcesWarning: sources.length > 1 ? MULTIPLE_SOURCES_WARNING : null,
        sources,
      };
    });

  const summarizeDailyMetrics = (
    input: DailyMetricsSummaryInput,
  ): Effect.Effect<DailyMetricsSummary, StoreQueryError> =>
    Effect.gen(function* () {
      const daysInRange = yield* validateDateRange(input.startDate, input.endDate);

      const clauses = ["date >= ?", "date <= ?"];
      const values: Array<unknown> = [input.startDate, input.endDate];

      if (input.sourceKey?.trim()) {
        clauses.push("source_key = ?");
        values.push(input.sourceKey.trim());
      }

      const metrics = input.metrics
        ?.map((metric) => metric.trim())
        .filter((metric) => metric.length > 0);
      if (metrics && metrics.length > 0) {
        clauses.push(`metric IN (${metrics.map(() => "?").join(", ")})`);
        values.push(...metrics);
      }

      const rows = yield* sql.unsafe<{
        readonly avg_value: number;
        readonly days_recorded: number;
        readonly max_value: number;
        readonly metric: string;
        readonly min_value: number;
        readonly source_key: string;
        readonly sum_value: number;
        readonly unit: string;
      }>(
        `SELECT
            source_key,
            metric,
            unit,
            COUNT(*) AS days_recorded,
            MIN(value) AS min_value,
            MAX(value) AS max_value,
            AVG(value) AS avg_value,
            SUM(value) AS sum_value
          FROM daily_metrics
          WHERE ${clauses.join(" AND ")}
          GROUP BY source_key, metric, unit
          ORDER BY source_key ASC, metric ASC, unit ASC`,
        values,
      );

      const latestRows = yield* sql.unsafe<{
        readonly date: string;
        readonly metric: string;
        readonly source_key: string;
        readonly unit: string;
        readonly value: number;
      }>(
        `SELECT d.source_key, d.metric, d.unit, d.date, d.value
           FROM daily_metrics AS d
           WHERE ${clauses.map((clause) => clause.replace(/^(date|source_key|metric)/u, "d.$1")).join(" AND ")}
             AND d.id = (
               SELECT candidate.id
               FROM daily_metrics AS candidate
               WHERE candidate.source_key = d.source_key
                 AND candidate.metric = d.metric
                 AND candidate.unit = d.unit
                 AND candidate.date >= ?
                 AND candidate.date <= ?
               ORDER BY candidate.date DESC, candidate.id DESC
               LIMIT 1
             )`,
        [...values, input.startDate, input.endDate],
      );

      const latestByGroup = new Map(
        latestRows.map((row) => [
          JSON.stringify([row.source_key, row.metric, row.unit]),
          { date: row.date, value: row.value },
        ]),
      );

      const distinctSources = new Set<string>();
      const summaries = rows.map((row) => {
        distinctSources.add(row.source_key);
        const latest = latestByGroup.get(JSON.stringify([row.source_key, row.metric, row.unit]));
        return {
          avg: roundNumber(row.avg_value),
          daysInRange,
          daysRecorded: row.days_recorded,
          latestDate: latest?.date ?? input.endDate,
          latestValue: latest?.value ?? row.max_value,
          max: row.max_value,
          metric: row.metric,
          min: row.min_value,
          missingDays: Math.max(0, daysInRange - row.days_recorded),
          sourceKey: row.source_key,
          sum: roundNumber(row.sum_value),
          unit: row.unit,
        };
      });

      return {
        endDate: input.endDate,
        multipleSourcesWarning: distinctSources.size > 1 ? MULTIPLE_SOURCES_WARNING : null,
        startDate: input.startDate,
        summaries,
      };
    });

  const summarizeWorkouts = (
    input: WorkoutSummaryInput = {},
  ): Effect.Effect<WorkoutSummary, StoreQueryError> =>
    Effect.gen(function* () {
      const built = yield* buildWhereClause({
        cursor: undefined,
        cursorSql: "",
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
          ORDER BY source_key ASC, activity_type ASC, start_ms ASC, id ASC`,
        built.values,
      );

      interface Accumulator {
        activeEnergy: Map<string, { count: number; total: number }>;
        activityType: string;
        count: number;
        distance: Map<string, { count: number; total: number }>;
        duration: Map<string, { count: number; total: number }>;
        latestStart: string;
        latestStartMs: number;
        sourceKey: string;
      }

      const groups = new Map<string, Accumulator>();
      const distinctSources = new Set<string>();

      for (const row of rows) {
        distinctSources.add(row.source_key);
        const key = JSON.stringify([row.source_key, row.activity_type]);
        let group = groups.get(key);
        if (!group) {
          group = {
            activeEnergy: new Map(),
            activityType: row.activity_type,
            count: 0,
            distance: new Map(),
            duration: new Map(),
            latestStart: row.start,
            latestStartMs: row.start_ms,
            sourceKey: row.source_key,
          };
          groups.set(key, group);
        }

        group.count += 1;
        if (row.start_ms >= group.latestStartMs) {
          group.latestStartMs = row.start_ms;
          group.latestStart = row.start;
        }

        accumulateQuantity(group.duration, row.duration_value, row.duration_unit);
        accumulateQuantity(group.distance, row.distance_value, row.distance_unit);
        accumulateQuantity(group.activeEnergy, row.active_energy_value, row.active_energy_unit);
      }

      const summaries = [...groups.values()].map((group) => ({
        activeEnergy: finalizeQuantities(group.activeEnergy),
        activityType: group.activityType,
        count: group.count,
        distance: finalizeQuantities(group.distance),
        duration: finalizeQuantities(group.duration),
        latestStart: group.latestStart,
        sourceKey: group.sourceKey,
      }));

      return {
        multipleSourcesWarning: distinctSources.size > 1 ? MULTIPLE_SOURCES_WARNING : null,
        summaries,
      };
    });

  const summarizeSleep = (input: SleepSummaryInput): Effect.Effect<SleepSummary, StoreQueryError> =>
    Effect.gen(function* () {
      yield* validateDateRange(input.startDate, input.endDate);
      const timeZone = yield* resolveTimeZone(sql, input.timeZone, input.sourceKey);

      const startBufferMs = Date.parse(`${input.startDate}T00:00:00Z`) - DAY_MS;
      const endBufferMs = Date.parse(`${input.endDate}T00:00:00Z`) + 2 * DAY_MS;

      const clauses = ["end_ms > ?", "start_ms < ?"];
      const values: Array<unknown> = [startBufferMs, endBufferMs];
      if (input.sourceKey?.trim()) {
        clauses.push("source_key = ?");
        values.push(input.sourceKey.trim());
      }

      const rows = yield* sql.unsafe<{
        readonly end: string;
        readonly end_ms: number;
        readonly source_key: string;
        readonly start: string;
        readonly start_ms: number;
        readonly value: string;
      }>(
        `SELECT source_key, start, start_ms, end, end_ms, value
           FROM sleep
           WHERE ${clauses.join(" AND ")}
           ORDER BY source_key ASC, start_ms ASC, end_ms ASC, id ASC`,
        values,
      );

      const formatter = createIsoDateFormatter(timeZone);

      interface NightAccumulator {
        intervals: Array<{ endMs: number; startMs: number }>;
        nightDate: string;
        sourceKey: string;
        stages: Map<string, { intervalCount: number; totalMs: number }>;
        windowEnd: string;
        windowEndMs: number;
        windowStart: string;
        windowStartMs: number;
      }

      const nightsMap = new Map<string, NightAccumulator>();
      const distinctSources = new Set<string>();

      for (const row of rows) {
        // Records starting before local midday belong to the previous evening's night.
        const nightDate = formatIsoDateInTimeZone(formatter, row.start_ms - TWELVE_HOURS_MS);
        if (nightDate < input.startDate || nightDate > input.endDate) {
          continue;
        }

        distinctSources.add(row.source_key);
        const key = JSON.stringify([row.source_key, nightDate]);
        let night = nightsMap.get(key);
        if (!night) {
          night = {
            intervals: [],
            nightDate,
            sourceKey: row.source_key,
            stages: new Map(),
            windowEnd: row.end,
            windowEndMs: row.end_ms,
            windowStart: row.start,
            windowStartMs: row.start_ms,
          };
          nightsMap.set(key, night);
        }

        night.intervals.push({ endMs: row.end_ms, startMs: row.start_ms });
        if (row.start_ms < night.windowStartMs) {
          night.windowStartMs = row.start_ms;
          night.windowStart = row.start;
        }
        if (row.end_ms > night.windowEndMs) {
          night.windowEndMs = row.end_ms;
          night.windowEnd = row.end;
        }

        const durationMs = Math.max(0, row.end_ms - row.start_ms);
        const stage = night.stages.get(row.value) ?? { intervalCount: 0, totalMs: 0 };
        stage.intervalCount += 1;
        stage.totalMs += durationMs;
        night.stages.set(row.value, stage);
      }

      const nights = [...nightsMap.values()]
        .toSorted((left, right) => {
          const bySource = left.sourceKey.localeCompare(right.sourceKey);
          return bySource !== 0 ? bySource : left.nightDate.localeCompare(right.nightDate);
        })
        .map((night) => ({
          hasOverlaps: hasOverlappingIntervals(night.intervals),
          intervalCount: night.intervals.length,
          nightDate: night.nightDate,
          sourceKey: night.sourceKey,
          stages: [...night.stages.entries()]
            .toSorted(([left], [right]) => left.localeCompare(right))
            .map(([stage, stats]) => ({
              intervalCount: stats.intervalCount,
              stage,
              totalMinutes: roundNumber(stats.totalMs / 60_000, 1),
            })),
          windowEnd: night.windowEnd,
          windowStart: night.windowStart,
        }));

      return {
        endDate: input.endDate,
        multipleSourcesWarning: distinctSources.size > 1 ? MULTIPLE_SOURCES_WARNING : null,
        nights,
        startDate: input.startDate,
        timeZone,
      };
    });

  const summarizeSamples = (
    input: SamplesSummaryInput = {},
  ): Effect.Effect<SamplesSummary, StoreQueryError> =>
    Effect.gen(function* () {
      const built = yield* buildWhereClause({
        cursor: undefined,
        cursorSql: "",
        end: input.end,
        exactFilters: [
          ["source_key", input.sourceKey],
          ["type", input.type],
        ],
        intervalColumns: ["start_ms", "end_ms"],
        start: input.start,
      });

      const rows = yield* sql.unsafe<{
        readonly source_key: string;
        readonly start: string;
        readonly start_ms: number;
        readonly type: string;
        readonly unit: string;
        readonly value: number;
      }>(
        `SELECT source_key, type, unit, start, start_ms, value
           FROM samples
           ${built.sql}
           ORDER BY source_key ASC, type ASC, unit ASC, start_ms ASC, id ASC`,
        built.values,
      );

      const formatter = input.daily
        ? createIsoDateFormatter(yield* resolveTimeZone(sql, input.timeZone, input.sourceKey))
        : undefined;

      interface Bucket {
        count: number;
        max: number;
        min: number;
        sum: number;
      }

      interface SampleGroup extends Bucket {
        daily: Map<string, Bucket>;
        latestStart: string;
        latestStartMs: number;
        latestValue: number;
        sourceKey: string;
        type: string;
        unit: string;
      }

      const groups = new Map<string, SampleGroup>();
      const distinctSources = new Set<string>();

      for (const row of rows) {
        distinctSources.add(row.source_key);
        const key = JSON.stringify([row.source_key, row.type, row.unit]);
        let group = groups.get(key);
        if (!group) {
          group = {
            count: 0,
            daily: new Map(),
            latestStart: row.start,
            latestStartMs: row.start_ms,
            latestValue: row.value,
            max: row.value,
            min: row.value,
            sourceKey: row.source_key,
            sum: 0,
            type: row.type,
            unit: row.unit,
          };
          groups.set(key, group);
        }

        group.count += 1;
        group.sum += row.value;
        group.min = Math.min(group.min, row.value);
        group.max = Math.max(group.max, row.value);
        if (row.start_ms >= group.latestStartMs) {
          group.latestStartMs = row.start_ms;
          group.latestStart = row.start;
          group.latestValue = row.value;
        }

        if (formatter) {
          const date = formatIsoDateInTimeZone(formatter, row.start_ms);
          const bucket = group.daily.get(date);
          if (!bucket) {
            group.daily.set(date, { count: 1, max: row.value, min: row.value, sum: row.value });
          } else {
            bucket.count += 1;
            bucket.sum += row.value;
            bucket.min = Math.min(bucket.min, row.value);
            bucket.max = Math.max(bucket.max, row.value);
          }
        }
      }

      const summaries = [...groups.values()].map((group) => {
        const summary: Mutable<SamplesSummary["summaries"][number]> = {
          avg: roundNumber(group.sum / group.count),
          count: group.count,
          latestStart: group.latestStart,
          latestValue: group.latestValue,
          max: group.max,
          min: group.min,
          sourceKey: group.sourceKey,
          type: group.type,
          unit: group.unit,
        };
        if (formatter) {
          summary.daily = [...group.daily.entries()]
            .toSorted(([left], [right]) => left.localeCompare(right))
            .map(([date, bucket]) => ({
              avg: roundNumber(bucket.sum / bucket.count),
              count: bucket.count,
              date,
              max: bucket.max,
              min: bucket.min,
            }));
        }
        return summary;
      });

      return {
        multipleSourcesWarning: distinctSources.size > 1 ? MULTIPLE_SOURCES_WARNING : null,
        summaries,
      };
    });
  return {
    getDataCatalog,
    summarizeDailyMetrics,
    summarizeSamples,
    summarizeSleep,
    summarizeWorkouts,
  };
}

function validateDateRange(
  startDate: string,
  endDate: string,
): Effect.Effect<number, QueryValidationError> {
  if (!parseIsoDate(startDate)) {
    return Effect.fail(new QueryValidationError({ message: "startDate must be YYYY-MM-DD" }));
  }
  if (!parseIsoDate(endDate)) {
    return Effect.fail(new QueryValidationError({ message: "endDate must be YYYY-MM-DD" }));
  }
  const startMs = Date.parse(`${startDate}T00:00:00Z`);
  const endMs = Date.parse(`${endDate}T00:00:00Z`);
  if (endMs < startMs) {
    return Effect.fail(
      new QueryValidationError({ message: "endDate must be on or after startDate" }),
    );
  }
  const days = Math.round((endMs - startMs) / DAY_MS) + 1;
  if (days > MAX_SUMMARY_DAYS) {
    return Effect.fail(
      new QueryValidationError({
        message: `Date range spans ${days} days; maximum is ${MAX_SUMMARY_DAYS} days`,
      }),
    );
  }
  return Effect.succeed(days);
}

function resolveTimeZone(
  sql: SqlClient.SqlClient,
  requested: string | undefined,
  sourceKey: string | undefined,
): Effect.Effect<string, StoreQueryError> {
  return Effect.gen(function* () {
    const trimmed = requested?.trim();
    if (trimmed) {
      if (!isValidTimeZone(trimmed)) {
        return yield* new QueryValidationError({
          message: `Invalid IANA timeZone: ${trimmed}`,
        });
      }
      return trimmed;
    }

    const rows = sourceKey?.trim()
      ? yield* sql.unsafe<{ readonly range_time_zone: string }>(
          `SELECT range_time_zone FROM imports
           WHERE source_key = ?
           ORDER BY updated_at DESC, id DESC
           LIMIT 1`,
          [sourceKey.trim()],
        )
      : yield* sql.unsafe<{ readonly range_time_zone: string }>(
          `SELECT range_time_zone FROM imports
           ORDER BY updated_at DESC, id DESC
           LIMIT 1`,
        );

    const inferred = rows[0]?.range_time_zone;
    if (inferred && isValidTimeZone(inferred)) {
      return inferred;
    }

    return "UTC";
  });
}

function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone }).format(0);
    return true;
  } catch {
    return false;
  }
}

function createIsoDateFormatter(timeZone: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat("en-CA", {
    day: "2-digit",
    month: "2-digit",
    timeZone,
    year: "numeric",
  });
}

function formatIsoDateInTimeZone(formatter: Intl.DateTimeFormat, epochMs: number): string {
  return formatter.format(epochMs);
}

function hasOverlappingIntervals(
  intervals: ReadonlyArray<{ readonly endMs: number; readonly startMs: number }>,
): boolean {
  if (intervals.length < 2) {
    return false;
  }
  const sorted = intervals.toSorted((left, right) => left.startMs - right.startMs);
  let maxEnd = sorted[0].endMs;
  for (let index = 1; index < sorted.length; index++) {
    const current = sorted[index];
    if (current.startMs < maxEnd) {
      return true;
    }
    if (current.endMs > maxEnd) {
      maxEnd = current.endMs;
    }
  }
  return false;
}

function accumulateQuantity(
  target: Map<string, { count: number; total: number }>,
  value: number | null,
  unit: string | null,
): void {
  if (value === null || unit === null) {
    return;
  }
  const entry = target.get(unit) ?? { count: 0, total: 0 };
  entry.count += 1;
  entry.total += value;
  target.set(unit, entry);
}

function finalizeQuantities(
  source: Map<string, { count: number; total: number }>,
): Array<{ avg: number; count: number; total: number; unit: string }> {
  return [...source.entries()]
    .toSorted(([left], [right]) => left.localeCompare(right))
    .map(([unit, stats]) => ({
      avg: roundNumber(stats.total / stats.count),
      count: stats.count,
      total: roundNumber(stats.total),
      unit,
    }));
}

function roundNumber(value: number, decimals = 2): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}
