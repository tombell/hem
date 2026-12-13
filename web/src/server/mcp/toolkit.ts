import { Context, Effect, Schema } from "effect";
import { Tool, Toolkit } from "effect/ai";
import type { SqlError } from "effect/sql/SqlError";

import {
  CategorySamplesPageSchema,
  DailyMetricsPageSchema,
  DailyMetricsSummarySchema,
  DataCatalogSchema,
  ImportsPageSchema,
  SamplesPageSchema,
  SamplesSummarySchema,
  SleepPageSchema,
  SleepSummarySchema,
  WorkoutSummarySchema,
  WorkoutsPageSchema,
} from "../schema.ts";
import { HealthStore } from "../store.ts";
import type { QueryValidationError } from "../store.ts";

/** Page sizes for record tools are smaller than the HTTP API's to keep agent context small. */
const DEFAULT_TOOL_LIMIT = 100;
const MAX_TOOL_LIMIT = 500;

export class InvalidQuery extends Schema.TaggedError<InvalidQuery>()("InvalidQuery", {
  message: Schema.String,
}) {}

const text = (description: string) => Schema.String.annotate({ description });
const optional = <S extends Schema.Top>(schema: S) => Schema.optionalKey(schema);

const SourceKey = optional(
  text("Exact sourceKey from get_data_catalog. Filter to one source to avoid double counting."),
);
const Start = optional(text("Include records ending after this RFC 3339 timestamp."));
const End = optional(text("Include records starting before this RFC 3339 timestamp."));
const StartDate = text("First day, YYYY-MM-DD.");
const EndDate = text("Last day, YYYY-MM-DD (inclusive). At most 366 days after startDate.");
const TimeZone = optional(
  text("IANA time zone for day boundaries. Defaults to the source's latest export time zone."),
);
const Limit = optional(
  Schema.Finite.annotate({
    description: `Page size, 1-${MAX_TOOL_LIMIT}. Defaults to ${DEFAULT_TOOL_LIMIT}.`,
  }),
);
const Cursor = optional(text("nextCursor from the previous page of the same tool."));

const READ_ONLY = Context.make(Tool.Readonly, true).pipe(
  Context.add(Tool.Destructive, false),
  Context.add(Tool.Idempotent, true),
  Context.add(Tool.OpenWorld, false),
);

export const HemToolkit = Toolkit.make(
  Tool.make("get_data_catalog", {
    description:
      "Start here. Lists each export source with its sourceKey, date coverage, latest time zone, and the daily metrics, sample types, category types, workout types, and sleep stages it has recorded.",
    success: DataCatalogSchema,
  }).annotateMerge(READ_ONLY),
  Tool.make("list_imports", {
    description:
      "Lists export batches (newest first) to check data freshness and coverage. Does not return raw payloads.",
    failure: InvalidQuery,
    parameters: Schema.Struct({
      cursor: Cursor,
      end: End,
      limit: Limit,
      sourceKey: SourceKey,
      start: Start,
    }),
    success: ImportsPageSchema,
  }).annotateMerge(READ_ONLY),
  Tool.make("get_daily_metrics_summary", {
    description:
      "Per source, metric, and unit over a date range: days recorded, missing days, min, max, average, sum, and latest value. Missing days are gaps, not zero.",
    failure: InvalidQuery,
    parameters: Schema.Struct({
      endDate: EndDate,
      metrics: optional(
        Schema.Array(Schema.String).annotate({
          description: "Metric names to include; all if omitted.",
        }),
      ),
      sourceKey: SourceKey,
      startDate: StartDate,
    }),
    success: DailyMetricsSummarySchema,
  }).annotateMerge(READ_ONLY),
  Tool.make("get_workout_summary", {
    description:
      "Per source and activity type: workout count, latest start, and duration, distance, and active energy totals per unit.",
    failure: InvalidQuery,
    parameters: Schema.Struct({
      activityType: optional(text("Workout activity type, e.g. running.")),
      end: End,
      sourceKey: SourceKey,
      start: Start,
    }),
    success: WorkoutSummarySchema,
  }).annotateMerge(READ_ONLY),
  Tool.make("get_sleep_summary", {
    description:
      "Sleep grouped by night (intervals starting before local midday belong to the previous night), with minutes per stage. hasOverlaps marks nights whose intervals overlap (inBed usually overlaps asleep stages), so do not add stages together blindly.",
    failure: InvalidQuery,
    parameters: Schema.Struct({
      endDate: EndDate,
      sourceKey: SourceKey,
      startDate: StartDate,
      timeZone: TimeZone,
    }),
    success: SleepSummarySchema,
  }).annotateMerge(READ_ONLY),
  Tool.make("get_samples_summary", {
    description:
      "Per source, sample type, and unit: count, min, max, average, and latest value, optionally rolled up by local day. Use a time range for high-frequency types such as heartRate.",
    failure: InvalidQuery,
    parameters: Schema.Struct({
      daily: optional(Schema.Boolean.annotate({ description: "Include a per-day rollup." })),
      end: End,
      sourceKey: SourceKey,
      start: Start,
      timeZone: TimeZone,
      type: optional(text("Sample type, e.g. restingHeartRate.")),
    }),
    success: SamplesSummarySchema,
  }).annotateMerge(READ_ONLY),
  Tool.make("get_daily_metrics", {
    description:
      "Daily metric records ordered by date. Prefer get_daily_metrics_summary for analysis.",
    failure: InvalidQuery,
    parameters: Schema.Struct({
      cursor: Cursor,
      endDate: optional(EndDate),
      limit: Limit,
      metric: optional(text("Metric name, e.g. steps.")),
      sourceKey: SourceKey,
      startDate: optional(StartDate),
    }),
    success: DailyMetricsPageSchema,
  }).annotateMerge(READ_ONLY),
  Tool.make("get_workouts", {
    description: "Workout records ordered by start time.",
    failure: InvalidQuery,
    parameters: Schema.Struct({
      activityType: optional(text("Workout activity type, e.g. running.")),
      cursor: Cursor,
      end: End,
      limit: Limit,
      sourceKey: SourceKey,
      start: Start,
    }),
    success: WorkoutsPageSchema,
  }).annotateMerge(READ_ONLY),
  Tool.make("get_sleep", {
    description: "Sleep stage intervals ordered by start time. Intervals can overlap.",
    failure: InvalidQuery,
    parameters: Schema.Struct({
      cursor: Cursor,
      end: End,
      limit: Limit,
      sourceKey: SourceKey,
      start: Start,
      value: optional(text("Sleep stage, e.g. asleepCore.")),
    }),
    success: SleepPageSchema,
  }).annotateMerge(READ_ONLY),
  Tool.make("get_samples", {
    description: "Quantity samples ordered by start time.",
    failure: InvalidQuery,
    parameters: Schema.Struct({
      cursor: Cursor,
      end: End,
      limit: Limit,
      sourceKey: SourceKey,
      start: Start,
      type: optional(text("Sample type, e.g. restingHeartRate.")),
    }),
    success: SamplesPageSchema,
  }).annotateMerge(READ_ONLY),
  Tool.make("get_category_samples", {
    description: "Category samples (such as mindful sessions or symptoms) ordered by start time.",
    failure: InvalidQuery,
    parameters: Schema.Struct({
      cursor: Cursor,
      end: End,
      limit: Limit,
      sourceKey: SourceKey,
      start: Start,
      type: optional(text("Category type, e.g. mindfulSession.")),
      value: optional(text("Category value.")),
    }),
    success: CategorySamplesPageSchema,
  }).annotateMerge(READ_ONLY),
);

/** Query errors become tool errors the agent can correct; database errors stay internal. */
function toToolResult<A>(
  effect: Effect.Effect<A, QueryValidationError | SqlError>,
): Effect.Effect<A, InvalidQuery> {
  return effect.pipe(
    Effect.catchTags({
      QueryValidationError: (error) => Effect.fail(new InvalidQuery({ message: error.message })),
      SqlError: (error) => Effect.die(error),
    }),
  );
}

const page = { defaultLimit: DEFAULT_TOOL_LIMIT, maxLimit: MAX_TOOL_LIMIT };

export const HemToolkitHandlers = HemToolkit.toLayer(
  Effect.gen(function* () {
    const store = yield* HealthStore;
    return {
      get_category_samples: (params) =>
        toToolResult(store.listCategorySamples({ ...params, ...page })),
      get_daily_metrics: (params) => toToolResult(store.listDailyMetrics({ ...params, ...page })),
      get_daily_metrics_summary: (params) => toToolResult(store.summarizeDailyMetrics(params)),
      get_data_catalog: () => store.getDataCatalog().pipe(Effect.orDie),
      get_samples: (params) => toToolResult(store.listSamples({ ...params, ...page })),
      get_samples_summary: (params) => toToolResult(store.summarizeSamples(params)),
      get_sleep: (params) => toToolResult(store.listSleep({ ...params, ...page })),
      get_sleep_summary: (params) => toToolResult(store.summarizeSleep(params)),
      get_workout_summary: (params) => toToolResult(store.summarizeWorkouts(params)),
      get_workouts: (params) => toToolResult(store.listWorkouts({ ...params, ...page })),
      list_imports: (params) => toToolResult(store.listImports({ ...params, ...page })),
    };
  }),
);
