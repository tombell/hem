import { Effect, Schema } from "effect";

import { parseIsoDate, parseRfc3339 } from "./date-time.ts";

export const NonEmptyTrimmedString = Schema.String.check(
  Schema.makeFilter((value) => value.trim().length > 0 || "must be a non-empty string"),
);

export const TrimmedNonEmptyString = Schema.Trim.check(
  Schema.makeFilter((value) => value.length > 0 || "must be a non-empty string"),
);

export const IsoDateSchema = Schema.String.annotate({ format: "date" }).check(
  Schema.makeFilter((value) => parseIsoDate(value) !== undefined || "must be YYYY-MM-DD"),
);

export const Rfc3339TimestampSchema = Schema.String.annotate({ format: "date-time" }).check(
  Schema.makeFilter(
    (value) => parseRfc3339(value) !== undefined || "must be an RFC 3339 timestamp",
  ),
);

export const QuantityValueSchema = Schema.Struct({
  unit: NonEmptyTrimmedString,
  value: Schema.Finite,
});

export type QuantityValue = Schema.Schema.Type<typeof QuantityValueSchema>;

export const NullableQuantityValueSchema = Schema.NullOr(QuantityValueSchema);

export const SourceInfoSchema = Schema.Struct({
  app: Schema.optionalKey(Schema.String),
  bundleIdentifier: Schema.optionalKey(Schema.String),
  deviceIdentifier: Schema.optionalKey(Schema.String),
  deviceName: Schema.optionalKey(Schema.String),
  deviceSystemName: Schema.optionalKey(Schema.String),
  deviceSystemVersion: Schema.optionalKey(Schema.String),
}).check(
  Schema.makeFilter(
    (source) =>
      Boolean(source.deviceIdentifier?.trim() || source.deviceName?.trim()) ||
      "source.deviceIdentifier or source.deviceName is required",
  ),
);

export type SourceInfo = Schema.Schema.Type<typeof SourceInfoSchema>;

export const RangeInfoSchema = Schema.Struct({
  calendar: NonEmptyTrimmedString,
  end: Rfc3339TimestampSchema,
  kind: NonEmptyTrimmedString,
  start: Rfc3339TimestampSchema,
  timeZone: NonEmptyTrimmedString,
}).check(
  Schema.makeFilter((range) => {
    const start = parseRfc3339(range.start);
    const end = parseRfc3339(range.end);
    return (
      (start !== undefined && end !== undefined && end > start) ||
      "range.end must be after range.start"
    );
  }),
);

export type RangeInfo = Schema.Schema.Type<typeof RangeInfoSchema>;

export const DailyMetricRecordSchema = Schema.Record(
  Schema.String,
  Schema.Union([QuantityValueSchema, Schema.String]),
).check(
  Schema.makeFilter((record) => {
    const date = record.date;
    if (typeof date !== "string" || !parseIsoDate(date)) {
      return "dailyMetrics[].date must be YYYY-MM-DD";
    }
    for (const [metric, value] of Object.entries(record)) {
      if (metric === "date") {
        continue;
      }
      if (!isQuantityValue(value)) {
        return `dailyMetrics[].${metric} must have numeric value and unit`;
      }
    }
    return true;
  }),
);

export interface DailyMetricRecord {
  readonly date: string;
  readonly [metric: string]: QuantityValue | string;
}

const intervalCheck = Schema.makeFilter(
  (interval: { readonly end: string; readonly start: string }) => {
    const start = parseRfc3339(interval.start);
    const end = parseRfc3339(interval.end);
    return (
      (start !== undefined && end !== undefined && end >= start) || "end must not be before start"
    );
  },
);

export const SampleRecordSchema = Schema.Struct({
  end: Rfc3339TimestampSchema,
  id: Schema.optionalKey(TrimmedNonEmptyString),
  start: Rfc3339TimestampSchema,
  type: NonEmptyTrimmedString,
  unit: NonEmptyTrimmedString,
  value: Schema.Finite,
}).check(intervalCheck);

export type SampleRecord = Schema.Schema.Type<typeof SampleRecordSchema>;

export const CategorySampleRecordSchema = Schema.Struct({
  end: Rfc3339TimestampSchema,
  id: Schema.optionalKey(TrimmedNonEmptyString),
  start: Rfc3339TimestampSchema,
  type: NonEmptyTrimmedString,
  value: NonEmptyTrimmedString,
}).check(intervalCheck);

export type CategorySampleRecord = Schema.Schema.Type<typeof CategorySampleRecordSchema>;

export const WorkoutRecordSchema = Schema.Struct({
  activeEnergy: Schema.optionalKey(QuantityValueSchema),
  activityType: NonEmptyTrimmedString,
  distance: Schema.optionalKey(QuantityValueSchema),
  duration: Schema.optionalKey(QuantityValueSchema),
  end: Rfc3339TimestampSchema,
  id: Schema.optionalKey(TrimmedNonEmptyString),
  start: Rfc3339TimestampSchema,
}).check(intervalCheck);

export type WorkoutRecord = Schema.Schema.Type<typeof WorkoutRecordSchema>;

export const SleepRecordSchema = Schema.Struct({
  end: Rfc3339TimestampSchema,
  id: Schema.optionalKey(TrimmedNonEmptyString),
  start: Rfc3339TimestampSchema,
  value: NonEmptyTrimmedString,
}).check(intervalCheck);

export type SleepRecord = Schema.Schema.Type<typeof SleepRecordSchema>;

export const HealthPayloadSchema = Schema.Struct({
  categorySamples: Schema.Array(CategorySampleRecordSchema).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed([])),
  ),
  dailyMetrics: Schema.Array(DailyMetricRecordSchema).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed([])),
  ),
  generatedAt: Rfc3339TimestampSchema,
  range: RangeInfoSchema,
  samples: Schema.Array(SampleRecordSchema).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  schemaVersion: Schema.Literal(1),
  sleep: Schema.Array(SleepRecordSchema).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  source: SourceInfoSchema,
  workouts: Schema.Array(WorkoutRecordSchema).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed([])),
  ),
}).check(
  Schema.makeFilter((payload) => {
    const rangeStart = parseRfc3339(payload.range.start);
    const rangeEnd = parseRfc3339(payload.range.end);
    if (rangeStart === undefined || rangeEnd === undefined) {
      return "range.start and range.end must be valid RFC 3339 timestamps";
    }
    const groups = [
      ["categorySamples", payload.categorySamples],
      ["samples", payload.samples],
      ["workouts", payload.workouts],
      ["sleep", payload.sleep],
    ] as const;

    for (const [name, records] of groups) {
      for (const [index, record] of records.entries()) {
        const start = parseRfc3339(record.start);
        // A record may end after the range. Exports split at midnight would lose it otherwise.
        if (start === undefined || start < rangeStart || start > rangeEnd) {
          return `${name}[${index}] must start within range`;
        }
      }
    }
    return true;
  }),
);

export type HealthPayload = Schema.Schema.Type<typeof HealthPayloadSchema>;

export const decodeHealthPayload = Schema.decodeUnknownEffect(HealthPayloadSchema);

export function getSourceKey(payload: HealthPayload): string {
  const deviceIdentifier = payload.source.deviceIdentifier?.trim();
  if (deviceIdentifier) {
    return deviceIdentifier;
  }
  return (payload.source.deviceName ?? "").trim();
}

export function isQuantityValue(value: unknown): value is QuantityValue {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    "value" in value &&
    "unit" in value &&
    typeof value.value === "number" &&
    Number.isFinite(value.value) &&
    typeof value.unit === "string" &&
    value.unit.trim().length > 0
  );
}

// --- Response Schemas ---
// Output-only schemas use Schema.Finite so the JSON Schemas sent to MCP clients stay small.

export const OkResponseSchema = Schema.Struct({
  ok: Schema.Literal(true),
});

export const ErrorEnvelopeSchema = Schema.Struct({
  error: Schema.Struct({
    category: Schema.String,
    message: Schema.String,
  }),
  ok: Schema.Literal(false),
});

export const ImportCountsSchema = Schema.Struct({
  categorySamples: Schema.Finite,
  dailyMetrics: Schema.Finite,
  samples: Schema.Finite,
  sleep: Schema.Finite,
  workouts: Schema.Finite,
});

export type ImportCounts = Schema.Schema.Type<typeof ImportCountsSchema>;

export const ImportStatusSchema = Schema.Literals(["created", "duplicate", "replaced"]);
export type ImportStatus = Schema.Schema.Type<typeof ImportStatusSchema>;

export const ImportResponseSchema = Schema.Struct({
  counts: ImportCountsSchema,
  importId: Schema.Finite,
  ok: Schema.Literal(true),
  status: ImportStatusSchema,
});

export const StoredSourceSchema = Schema.Struct({
  app: Schema.optionalKey(Schema.String),
  bundleIdentifier: Schema.optionalKey(Schema.String),
  deviceIdentifier: Schema.optionalKey(Schema.String),
  deviceName: Schema.optionalKey(Schema.String),
});

export type StoredSource = Schema.Schema.Type<typeof StoredSourceSchema>;

export const SourceSummarySchema = Schema.Struct({
  firstImportedAt: Schema.String,
  importCount: Schema.Finite,
  lastImportedAt: Schema.String,
  source: StoredSourceSchema,
  sourceKey: Schema.String,
});

export type SourceSummary = Schema.Schema.Type<typeof SourceSummarySchema>;

export const ImportMetadataSchema = Schema.Struct({
  createdAt: Schema.String,
  generatedAt: Schema.String,
  id: Schema.Finite,
  payloadHash: Schema.String,
  range: RangeInfoSchema,
  schemaVersion: Schema.Finite,
  source: StoredSourceSchema,
  sourceKey: Schema.String,
  updatedAt: Schema.String,
});

export type ImportMetadata = Schema.Schema.Type<typeof ImportMetadataSchema>;

export const DailyMetricRowSchema = Schema.Struct({
  date: Schema.String,
  id: Schema.Finite,
  importId: Schema.Finite,
  metric: Schema.String,
  sourceKey: Schema.String,
  unit: Schema.String,
  updatedAt: Schema.String,
  value: Schema.Finite,
});

export type DailyMetricRow = Schema.Schema.Type<typeof DailyMetricRowSchema>;

export const SampleRowSchema = Schema.Struct({
  end: Schema.String,
  externalId: Schema.NullOr(Schema.String),
  id: Schema.Finite,
  importId: Schema.Finite,
  sourceKey: Schema.String,
  start: Schema.String,
  type: Schema.String,
  unit: Schema.String,
  updatedAt: Schema.String,
  value: Schema.Finite,
});

export type SampleRow = Schema.Schema.Type<typeof SampleRowSchema>;

export const CategorySampleRowSchema = Schema.Struct({
  end: Schema.String,
  externalId: Schema.NullOr(Schema.String),
  id: Schema.Finite,
  importId: Schema.Finite,
  sourceKey: Schema.String,
  start: Schema.String,
  type: Schema.String,
  updatedAt: Schema.String,
  value: Schema.String,
});

export type CategorySampleRow = Schema.Schema.Type<typeof CategorySampleRowSchema>;

export const WorkoutRowSchema = Schema.Struct({
  activeEnergy: NullableQuantityValueSchema,
  activityType: Schema.String,
  distance: NullableQuantityValueSchema,
  duration: NullableQuantityValueSchema,
  end: Schema.String,
  externalId: Schema.NullOr(Schema.String),
  id: Schema.Finite,
  importId: Schema.Finite,
  sourceKey: Schema.String,
  start: Schema.String,
  updatedAt: Schema.String,
  workoutKey: Schema.String,
});

export type WorkoutRow = Schema.Schema.Type<typeof WorkoutRowSchema>;

export const SleepRowSchema = Schema.Struct({
  end: Schema.String,
  externalId: Schema.NullOr(Schema.String),
  id: Schema.Finite,
  importId: Schema.Finite,
  sourceKey: Schema.String,
  start: Schema.String,
  updatedAt: Schema.String,
  value: Schema.String,
});

export type SleepRow = Schema.Schema.Type<typeof SleepRowSchema>;

export const SourcesPageSchema = Schema.Struct({
  hasMore: Schema.Boolean,
  nextCursor: Schema.NullOr(Schema.String),
  sources: Schema.Array(SourceSummarySchema),
});

export const ImportsPageSchema = Schema.Struct({
  hasMore: Schema.Boolean,
  imports: Schema.Array(ImportMetadataSchema),
  nextCursor: Schema.NullOr(Schema.String),
});

export const ImportPayloadResponseSchema = Schema.Struct({
  import: ImportMetadataSchema,
  payload: Schema.Unknown,
});

export const DailyMetricsPageSchema = Schema.Struct({
  dailyMetrics: Schema.Array(DailyMetricRowSchema),
  hasMore: Schema.Boolean,
  nextCursor: Schema.NullOr(Schema.String),
});

export const SamplesPageSchema = Schema.Struct({
  hasMore: Schema.Boolean,
  nextCursor: Schema.NullOr(Schema.String),
  samples: Schema.Array(SampleRowSchema),
});

export const CategorySamplesPageSchema = Schema.Struct({
  categorySamples: Schema.Array(CategorySampleRowSchema),
  hasMore: Schema.Boolean,
  nextCursor: Schema.NullOr(Schema.String),
});

export const WorkoutsPageSchema = Schema.Struct({
  hasMore: Schema.Boolean,
  nextCursor: Schema.NullOr(Schema.String),
  workouts: Schema.Array(WorkoutRowSchema),
});

export const SleepPageSchema = Schema.Struct({
  hasMore: Schema.Boolean,
  nextCursor: Schema.NullOr(Schema.String),
  sleep: Schema.Array(SleepRowSchema),
});

// --- Analytics / MCP Summary Schemas ---

export const MetricUnitPairSchema = Schema.Struct({
  name: Schema.String,
  unit: Schema.String,
});

export const SourceCatalogSchema = Schema.Struct({
  categorySampleTypes: Schema.Array(Schema.String),
  dailyMetrics: Schema.Array(MetricUnitPairSchema),
  dailyMetricsDateRange: Schema.NullOr(
    Schema.Struct({
      maxDate: Schema.String,
      minDate: Schema.String,
    }),
  ),
  firstImportedAt: Schema.String,
  importCount: Schema.Finite,
  lastImportedAt: Schema.String,
  latestTimeZone: Schema.String,
  sampleTypes: Schema.Array(MetricUnitPairSchema),
  sleepStages: Schema.Array(Schema.String),
  source: StoredSourceSchema,
  sourceKey: Schema.String,
  workoutActivityTypes: Schema.Array(Schema.String),
});

export const DataCatalogSchema = Schema.Struct({
  multipleSourcesWarning: Schema.NullOr(Schema.String),
  sources: Schema.Array(SourceCatalogSchema),
});

export type DataCatalog = Schema.Schema.Type<typeof DataCatalogSchema>;

export const DailyMetricSummaryItemSchema = Schema.Struct({
  avg: Schema.Finite,
  daysInRange: Schema.Finite,
  daysRecorded: Schema.Finite,
  latestDate: Schema.String,
  latestValue: Schema.Finite,
  max: Schema.Finite,
  metric: Schema.String,
  min: Schema.Finite,
  missingDays: Schema.Finite,
  sourceKey: Schema.String,
  sum: Schema.Finite,
  unit: Schema.String,
});

export const DailyMetricsSummarySchema = Schema.Struct({
  endDate: Schema.String,
  multipleSourcesWarning: Schema.NullOr(Schema.String),
  startDate: Schema.String,
  summaries: Schema.Array(DailyMetricSummaryItemSchema),
});

export type DailyMetricsSummary = Schema.Schema.Type<typeof DailyMetricsSummarySchema>;

export const QuantityTotalSchema = Schema.Struct({
  avg: Schema.Finite,
  count: Schema.Finite,
  total: Schema.Finite,
  unit: Schema.String,
});

export const WorkoutSummaryItemSchema = Schema.Struct({
  activeEnergy: Schema.Array(QuantityTotalSchema),
  activityType: Schema.String,
  count: Schema.Finite,
  distance: Schema.Array(QuantityTotalSchema),
  duration: Schema.Array(QuantityTotalSchema),
  latestStart: Schema.String,
  sourceKey: Schema.String,
});

export const WorkoutSummarySchema = Schema.Struct({
  multipleSourcesWarning: Schema.NullOr(Schema.String),
  summaries: Schema.Array(WorkoutSummaryItemSchema),
});

export type WorkoutSummary = Schema.Schema.Type<typeof WorkoutSummarySchema>;

export const SleepStageSummarySchema = Schema.Struct({
  intervalCount: Schema.Finite,
  stage: Schema.String,
  totalMinutes: Schema.Finite,
});

export const SleepNightSummarySchema = Schema.Struct({
  hasOverlaps: Schema.Boolean,
  intervalCount: Schema.Finite,
  nightDate: Schema.String,
  sourceKey: Schema.String,
  stages: Schema.Array(SleepStageSummarySchema),
  windowEnd: Schema.String,
  windowStart: Schema.String,
});

export const SleepSummarySchema = Schema.Struct({
  endDate: Schema.String,
  multipleSourcesWarning: Schema.NullOr(Schema.String),
  nights: Schema.Array(SleepNightSummarySchema),
  startDate: Schema.String,
  timeZone: Schema.String,
});

export type SleepSummary = Schema.Schema.Type<typeof SleepSummarySchema>;

export const SampleDailyBucketSchema = Schema.Struct({
  avg: Schema.Finite,
  count: Schema.Finite,
  date: Schema.String,
  max: Schema.Finite,
  min: Schema.Finite,
});

export const SampleSummaryItemSchema = Schema.Struct({
  avg: Schema.Finite,
  count: Schema.Finite,
  daily: Schema.optionalKey(Schema.Array(SampleDailyBucketSchema)),
  latestStart: Schema.String,
  latestValue: Schema.Finite,
  max: Schema.Finite,
  min: Schema.Finite,
  sourceKey: Schema.String,
  type: Schema.String,
  unit: Schema.String,
});

export const SamplesSummarySchema = Schema.Struct({
  multipleSourcesWarning: Schema.NullOr(Schema.String),
  summaries: Schema.Array(SampleSummaryItemSchema),
});

export type SamplesSummary = Schema.Schema.Type<typeof SamplesSummarySchema>;
