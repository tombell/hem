import { Data } from "effect";
import type { SqlError } from "effect/sql/SqlError";

import type { ImportCounts, ImportStatus } from "./schema.ts";

export class QueryValidationError extends Data.TaggedError("QueryValidationError")<{
  readonly message: string;
}> {}

export class NotFoundError extends Data.TaggedError("NotFoundError")<{
  readonly message: string;
}> {}

export type StoreQueryError = QueryValidationError | SqlError;

export interface ImportResult {
  readonly counts: ImportCounts;
  readonly importId: number;
  readonly payloadHash: string;
  readonly sourceKey: string;
  readonly status: ImportStatus;
}

export interface PaginationInput {
  readonly cursor?: string | undefined;
  readonly defaultLimit?: number | undefined;
  readonly limit?: number | undefined;
  readonly maxLimit?: number | undefined;
}

export type SourcesQueryInput = PaginationInput;

export interface ImportsQueryInput extends PaginationInput {
  readonly end?: string | undefined;
  readonly sourceKey?: string | undefined;
  readonly start?: string | undefined;
}

export interface DailyMetricsQueryInput extends PaginationInput {
  readonly endDate?: string | undefined;
  readonly metric?: string | undefined;
  readonly sourceKey?: string | undefined;
  readonly startDate?: string | undefined;
}

export interface SamplesQueryInput extends PaginationInput {
  readonly end?: string | undefined;
  readonly sourceKey?: string | undefined;
  readonly start?: string | undefined;
  readonly type?: string | undefined;
}

export interface CategorySamplesQueryInput extends PaginationInput {
  readonly end?: string | undefined;
  readonly sourceKey?: string | undefined;
  readonly start?: string | undefined;
  readonly type?: string | undefined;
  readonly value?: string | undefined;
}

export interface WorkoutsQueryInput extends PaginationInput {
  readonly activityType?: string | undefined;
  readonly end?: string | undefined;
  readonly sourceKey?: string | undefined;
  readonly start?: string | undefined;
}

export interface SleepQueryInput extends PaginationInput {
  readonly end?: string | undefined;
  readonly sourceKey?: string | undefined;
  readonly start?: string | undefined;
  readonly value?: string | undefined;
}

export interface DailyMetricsSummaryInput {
  readonly endDate: string;
  readonly metrics?: ReadonlyArray<string> | undefined;
  readonly sourceKey?: string | undefined;
  readonly startDate: string;
}

export interface WorkoutSummaryInput {
  readonly activityType?: string | undefined;
  readonly end?: string | undefined;
  readonly sourceKey?: string | undefined;
  readonly start?: string | undefined;
}

export interface SleepSummaryInput {
  readonly endDate: string;
  readonly sourceKey?: string | undefined;
  readonly startDate: string;
  readonly timeZone?: string | undefined;
}

export interface SamplesSummaryInput {
  readonly daily?: boolean | undefined;
  readonly end?: string | undefined;
  readonly sourceKey?: string | undefined;
  readonly start?: string | undefined;
  readonly timeZone?: string | undefined;
  readonly type?: string | undefined;
}
