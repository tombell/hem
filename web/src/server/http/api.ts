import { Schema } from "effect";
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiMiddleware,
  HttpApiSchema,
  HttpApiSecurity,
  OpenApi,
} from "effect/http-api";

import {
  CategorySamplesPageSchema,
  DailyMetricsPageSchema,
  ErrorEnvelopeSchema,
  HealthPayloadSchema,
  ImportPayloadResponseSchema,
  ImportResponseSchema,
  ImportsPageSchema,
  OkResponseSchema,
  SamplesPageSchema,
  SleepPageSchema,
  SourcesPageSchema,
  WorkoutsPageSchema,
} from "../schema.ts";

// The router in routes.ts implements this API by hand. This definition exists so `/openapi.json`
// is generated from the same Effect schemas the server uses, and so contract tests can decode
// real responses with each endpoint's declared schemas.

const ErrorResponse = ErrorEnvelopeSchema.annotate({ identifier: "ErrorResponse" });
const OkResponse = OkResponseSchema.annotate({ identifier: "OkResponse" });
const ImportResponse = ImportResponseSchema.annotate({ identifier: "ImportResponse" });

const errorStatus = (status: number) => ErrorResponse.pipe(HttpApiSchema.status(status));

class RateLimit extends HttpApiMiddleware.Service<RateLimit>()("hem/RateLimit", {
  error: HttpApiSchema.WithHeaders(errorStatus(429), {
    "retry-after": Schema.String.annotate({ description: "Seconds until the window resets." }),
  }),
}) {}

class BearerAuth extends HttpApiMiddleware.Service<BearerAuth>()("hem/BearerAuth", {
  error: errorStatus(401),
  security: {
    bearerAuth: HttpApiSecurity.bearer.pipe(
      HttpApiSecurity.annotate(
        OpenApi.Description,
        "Bearer token authorizing Apple Health import and query endpoints.",
      ),
    ),
  },
}) {}

const Digits = (pattern: RegExp, description: string) =>
  Schema.String.check(Schema.isPattern(pattern)).annotate({ description });

const Timestamp = Schema.String.annotate({ format: "date-time" });
const IsoDate = Schema.String.annotate({ format: "date" });

const pageQuery = {
  cursor: Schema.optional(
    Schema.String.annotate({
      description: "Opaque cursor returned by the previous page for this endpoint.",
    }),
  ),
  limit: Schema.optional(Digits(/^\d+$/u, "Page size from 1 to 5000. Defaults to 500.")),
};

const overlapQuery = (noun: string) => ({
  end: Schema.optional(
    Timestamp.annotate({ description: `Filter ${noun} whose interval overlaps this end.` }),
  ),
  sourceKey: Schema.optional(Schema.String),
  start: Schema.optional(
    Timestamp.annotate({ description: `Filter ${noun} whose interval overlaps this start.` }),
  ),
});

const defaultResponseDescriptions = {
  401: "Missing or invalid bearer token.",
  429: "Rate limit exceeded.",
} satisfies Record<number, string>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/** Adds summary, description, and per-status response descriptions to an operation. */
const docs = (options: {
  readonly description?: string;
  readonly responses?: Record<number, string>;
  readonly summary: string;
}) =>
  OpenApi.annotations({
    description: options.description,
    summary: options.summary,
    transform: (operation) => {
      const descriptions = new Map(
        Object.entries({ ...defaultResponseDescriptions, ...options.responses }),
      );
      const responses: unknown = operation.responses;
      for (const [status, response] of Object.entries(isRecord(responses) ? responses : {})) {
        const description = descriptions.get(status);
        if (description !== undefined && isRecord(response)) {
          response.description = description;
        }
      }
      return operation;
    },
  });

const list = <const Name extends string, const Path extends `/${string}`>(
  name: Name,
  path: Path,
  options: {
    readonly description: string;
    readonly query: Schema.Struct.Fields;
    readonly success: Schema.Top;
    readonly successDescription: string;
    readonly summary: string;
  },
) =>
  HttpApiEndpoint.get(name, path, {
    error: errorStatus(400),
    query: { ...pageQuery, ...options.query },
    success: options.success,
  }).annotateMerge(
    docs({
      description: options.description,
      responses: { 200: options.successDescription, 400: "Invalid query parameter." },
      summary: options.summary,
    }),
  );

class OperationsGroup extends HttpApiGroup.make("operations", { topLevel: true })
  .add(
    HttpApiEndpoint.get("getHealth", "/health", { success: OkResponse }).annotateMerge(
      docs({ responses: { 200: "Process is running." }, summary: "Health check" }),
    ),
    HttpApiEndpoint.get("getReadiness", "/ready", {
      error: errorStatus(503),
      success: OkResponse,
    }).annotateMerge(
      docs({
        responses: { 200: "Database is reachable.", 503: "Service not ready." },
        summary: "Readiness check",
      }),
    ),
    HttpApiEndpoint.get("getOpenApiDocument", "/openapi.json", {
      success: Schema.Record(Schema.String, Schema.Unknown),
    }).annotateMerge(
      docs({ responses: { 200: "OpenAPI 3.1 document." }, summary: "OpenAPI document" }),
    ),
  )
  .middleware(RateLimit)
  .annotateMerge(OpenApi.annotations({ title: "Operations" })) {}

class AppleHealthGroup extends HttpApiGroup.make("appleHealth", { topLevel: true })
  .add(
    HttpApiEndpoint.post("importAppleHealthExport", "/apple-health/import", {
      error: [errorStatus(400), errorStatus(413), errorStatus(500)],
      payload: HealthPayloadSchema.annotate({ identifier: "AppleHealthImportPayload" }),
      success: [ImportResponse, ImportResponse.pipe(HttpApiSchema.status(201))],
    }).annotateMerge(
      docs({
        description: "Imports a weekly Apple Health JSON export into SQLite storage.",
        responses: {
          200: "Duplicate or replacement import accepted.",
          201: "New import accepted.",
          400: "Invalid payload or content type.",
          413: "Request body too large.",
          500: "Server-side import failure.",
        },
        summary: "Import Apple Health export",
      }),
    ),
    HttpApiEndpoint.get("testAppleHealthImportConnection", "/apple-health/import/test", {
      success: OkResponse,
    }).annotateMerge(
      docs({
        description: "Checks the bearer token without importing data.",
        responses: { 200: "Token accepted." },
        summary: "Test import connection",
      }),
    ),
    list("listSources", "/apple-health/sources", {
      description: "Lists sources that have imported data.",
      query: {},
      success: SourcesPageSchema.annotate({ identifier: "SourcesResponse" }),
      successDescription: "Sources.",
      summary: "List sources",
    }),
    list("listImports", "/apple-health/imports", {
      description: "Lists import metadata.",
      query: overlapQuery("imports"),
      success: ImportsPageSchema.annotate({ identifier: "ImportsResponse" }),
      successDescription: "Imports.",
      summary: "List imports",
    }),
    HttpApiEndpoint.get("getImportPayload", "/apple-health/imports/:id/payload", {
      error: errorStatus(404),
      params: { id: Digits(/^[1-9]\d*$/u, "Import ID.") },
      success: ImportPayloadResponseSchema.annotate({ identifier: "ImportPayloadResponse" }),
    }).annotateMerge(
      docs({
        description: "Returns the stored raw payload for one import.",
        responses: { 200: "Import metadata and raw payload.", 404: "Import not found." },
        summary: "Get import payload",
      }),
    ),
    list("listDailyMetrics", "/apple-health/daily-metrics", {
      description: "Returns normalized daily metrics.",
      query: {
        endDate: Schema.optional(IsoDate),
        metric: Schema.optional(Schema.String),
        sourceKey: Schema.optional(Schema.String),
        startDate: Schema.optional(IsoDate),
      },
      success: DailyMetricsPageSchema.annotate({ identifier: "DailyMetricsResponse" }),
      successDescription: "Daily metrics.",
      summary: "List daily metrics",
    }),
    list("listSamples", "/apple-health/samples", {
      description:
        "Returns normalized sampled metrics such as resting heart rate, HRV, VO2 max, and body mass.",
      query: { ...overlapQuery("samples"), type: Schema.optional(Schema.String) },
      success: SamplesPageSchema.annotate({ identifier: "SamplesResponse" }),
      successDescription: "Samples.",
      summary: "List samples",
    }),
    list("listCategorySamples", "/apple-health/category-samples", {
      description: "Returns normalized category samples.",
      query: {
        ...overlapQuery("category samples"),
        type: Schema.optional(Schema.String),
        value: Schema.optional(Schema.String),
      },
      success: CategorySamplesPageSchema.annotate({ identifier: "CategorySamplesResponse" }),
      successDescription: "Category samples.",
      summary: "List category samples",
    }),
    list("listWorkouts", "/apple-health/workouts", {
      description: "Returns normalized workouts.",
      query: { ...overlapQuery("workouts"), activityType: Schema.optional(Schema.String) },
      success: WorkoutsPageSchema.annotate({ identifier: "WorkoutsResponse" }),
      successDescription: "Workouts.",
      summary: "List workouts",
    }),
    list("listSleep", "/apple-health/sleep", {
      description: "Returns normalized sleep intervals.",
      query: { ...overlapQuery("sleep intervals"), value: Schema.optional(Schema.String) },
      success: SleepPageSchema.annotate({ identifier: "SleepResponse" }),
      successDescription: "Sleep intervals.",
      summary: "List sleep",
    }),
  )
  .middleware(BearerAuth)
  .middleware(RateLimit)
  .annotateMerge(OpenApi.annotations({ title: "Apple Health" })) {}

export class HemApi extends HttpApi.make("hem")
  .add(OperationsGroup)
  .add(AppleHealthGroup)
  .annotateMerge(
    OpenApi.annotations({
      description: "Private receiver for Hermes Health Bridge Apple Health exports.",
      title: "Hermes Health Receiver API",
      version: "0.1.0",
    }),
  ) {}

export const openApiDocument = OpenApi.fromApi(HemApi);
