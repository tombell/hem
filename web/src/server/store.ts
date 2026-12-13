import { Context, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import type { SqlError } from "effect/sql/SqlError";

import type {
  CategorySampleRow,
  DailyMetricRow,
  DailyMetricsSummary,
  DataCatalog,
  HealthPayload,
  ImportMetadata,
  SampleRow,
  SamplesSummary,
  SleepRow,
  SleepSummary,
  SourceSummary,
  WorkoutRow,
  WorkoutSummary,
} from "./schema.ts";
// HealthStoreLayer below is the owning Layer; these build its implementation.
/* oxlint-disable anti-slop-effect/no-service-constructor-imports */
import { makeAnalytics } from "./store-analytics.ts";
import { makeImportPayload } from "./store-import.ts";
import { makeRecordQueries } from "./store-records.ts";
/* oxlint-enable anti-slop-effect/no-service-constructor-imports */
import type {
  CategorySamplesQueryInput,
  DailyMetricsQueryInput,
  DailyMetricsSummaryInput,
  ImportResult,
  ImportsQueryInput,
  NotFoundError,
  SamplesQueryInput,
  SamplesSummaryInput,
  SleepQueryInput,
  SleepSummaryInput,
  SourcesQueryInput,
  StoreQueryError,
  WorkoutSummaryInput,
  WorkoutsQueryInput,
} from "./store-types.ts";

export * from "./store-types.ts";

export interface HealthStoreShape {
  readonly checkReady: () => Effect.Effect<void, SqlError>;
  readonly getDataCatalog: () => Effect.Effect<DataCatalog, SqlError>;
  readonly getImportPayload: (
    importId: number,
  ) => Effect.Effect<
    { readonly import: ImportMetadata; readonly payload: unknown },
    NotFoundError | SqlError
  >;
  readonly importPayload: (
    payload: HealthPayload,
    rawJson: string,
  ) => Effect.Effect<ImportResult, SqlError>;
  readonly listCategorySamples: (input?: CategorySamplesQueryInput) => Effect.Effect<
    {
      readonly categorySamples: Array<CategorySampleRow>;
      readonly hasMore: boolean;
      readonly nextCursor: string | null;
    },
    StoreQueryError
  >;
  readonly listDailyMetrics: (input?: DailyMetricsQueryInput) => Effect.Effect<
    {
      readonly dailyMetrics: Array<DailyMetricRow>;
      readonly hasMore: boolean;
      readonly nextCursor: string | null;
    },
    StoreQueryError
  >;
  readonly listImports: (input?: ImportsQueryInput) => Effect.Effect<
    {
      readonly hasMore: boolean;
      readonly imports: Array<ImportMetadata>;
      readonly nextCursor: string | null;
    },
    StoreQueryError
  >;
  readonly listSamples: (input?: SamplesQueryInput) => Effect.Effect<
    {
      readonly hasMore: boolean;
      readonly nextCursor: string | null;
      readonly samples: Array<SampleRow>;
    },
    StoreQueryError
  >;
  readonly listSleep: (input?: SleepQueryInput) => Effect.Effect<
    {
      readonly hasMore: boolean;
      readonly nextCursor: string | null;
      readonly sleep: Array<SleepRow>;
    },
    StoreQueryError
  >;
  readonly listSources: (input?: SourcesQueryInput) => Effect.Effect<
    {
      readonly hasMore: boolean;
      readonly nextCursor: string | null;
      readonly sources: Array<SourceSummary>;
    },
    StoreQueryError
  >;
  readonly listWorkouts: (input?: WorkoutsQueryInput) => Effect.Effect<
    {
      readonly hasMore: boolean;
      readonly nextCursor: string | null;
      readonly workouts: Array<WorkoutRow>;
    },
    StoreQueryError
  >;
  readonly summarizeDailyMetrics: (
    input: DailyMetricsSummaryInput,
  ) => Effect.Effect<DailyMetricsSummary, StoreQueryError>;
  readonly summarizeSamples: (
    input?: SamplesSummaryInput,
  ) => Effect.Effect<SamplesSummary, StoreQueryError>;
  readonly summarizeSleep: (
    input: SleepSummaryInput,
  ) => Effect.Effect<SleepSummary, StoreQueryError>;
  readonly summarizeWorkouts: (
    input?: WorkoutSummaryInput,
  ) => Effect.Effect<WorkoutSummary, StoreQueryError>;
}

export class HealthStore extends Context.Service<HealthStore, HealthStoreShape>()(
  "hem/HealthStore",
) {}

export const HealthStoreLayer: Layer.Layer<HealthStore, never, SqlClient.SqlClient> = Layer.effect(
  HealthStore,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return {
      ...makeAnalytics(sql),
      ...makeRecordQueries(sql),
      checkReady: () => sql.unsafe("SELECT 1").pipe(Effect.asVoid),
      importPayload: makeImportPayload(sql),
    };
  }),
);
