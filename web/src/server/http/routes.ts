import { ByteSize, Effect, Predicate, Result, Schema, SchemaIssue } from "effect";
import { HttpIncomingMessage, HttpRouter } from "effect/http";
import type { HttpServerRequest, HttpServerResponse } from "effect/http";

import openApiDocument from "../../contract/openapi.json" with { type: "json" };
import type { AppConfigShape } from "../app-config.ts";
import { HealthPayloadSchema } from "../schema.ts";
import { HealthStore, NotFoundError, QueryValidationError } from "../store.ts";
import type { HealthStoreShape, PaginationInput, StoreQueryError } from "../store.ts";
import { elapsedMs, RequestLogger } from "./logger.ts";
import type { RequestLoggerShape } from "./logger.ts";
import {
  errorResponse,
  hasBearerToken,
  jsonResponse,
  requestPath,
  unauthorizedResponse,
} from "./responses.ts";

type Method = "DELETE" | "GET" | "PATCH" | "POST" | "PUT";
type Handler = (
  request: HttpServerRequest.HttpServerRequest,
) => Effect.Effect<HttpServerResponse.HttpServerResponse, unknown>;
type Path = HttpRouter.PathInput;

const METHODS: ReadonlyArray<Method> = ["DELETE", "GET", "PATCH", "POST", "PUT"];

const formatIssues = SchemaIssue.makeFormatterStandardSchemaV1();

const IMPORT_PAYLOAD_PATH = /^\/apple-health\/imports\/([1-9]\d*)\/payload$/u;

/** Registers the Apple Health HTTP API, operational endpoints, and JSON 404/405 fallbacks. */
export function httpRoutesLayer(config: AppConfigShape) {
  return HttpRouter.use((router) =>
    Effect.gen(function* () {
      const store = yield* HealthStore;
      const logger = yield* RequestLogger;

      const route = (method: Method, path: Path, handler: Handler) =>
        router.add(method, path, (request) =>
          handler(request).pipe(
            Effect.catchCause(() => {
              logger.error({
                category: "server_error",
                event: "http_request_error",
                method: request.method,
                path: requestPath(request),
                status: 500,
              });
              return Effect.succeed(errorResponse(500, "server_error", "Request failed"));
            }),
          ),
        );
      const only = (method: Method, path: Path, handler: Handler) =>
        Effect.gen(function* () {
          yield* route(method, path, handler);
          for (const other of METHODS.filter((candidate) => candidate !== method)) {
            yield* route(other, path, () =>
              Effect.succeed(
                errorResponse(405, "method_not_allowed", "Method not allowed", { Allow: method }),
              ),
            );
          }
        });

      yield* only("GET", "/health", () => Effect.succeed(jsonResponse(200, { ok: true })));
      yield* only("GET", "/ready", () => ready(store, logger));
      yield* only("GET", "/openapi.json", () =>
        Effect.succeed(
          jsonResponse(200, { ...openApiDocument, servers: [{ url: config.publicUrl }] }),
        ),
      );
      yield* only("POST", "/apple-health/import", (request) =>
        importPayload(request, config, store, logger),
      );
      yield* route("GET", "/apple-health/import/test", (request) =>
        Effect.sync(() => {
          const startedAt = performance.now();
          if (!hasBearerToken(request, config.bearerToken)) {
            logError(logger, startedAt, "auth", "apple_health_import_test_error");
            return unauthorizedResponse();
          }
          logger.info({ durationMs: elapsedMs(startedAt), event: "apple_health_import_test" });
          return jsonResponse(200, { ok: true });
        }),
      );
      yield* only("GET", "/apple-health/*", (request) => query(request, config, store, logger));
      yield* router.add("*", "*", () =>
        Effect.succeed(errorResponse(404, "not_found", "Not found")),
      );
    }),
  );
}

function ready(store: HealthStoreShape, logger: RequestLoggerShape) {
  const startedAt = performance.now();
  return store.checkReady().pipe(
    Effect.as(jsonResponse(200, { ok: true })),
    Effect.catchCause(() => {
      logger.error({ durationMs: elapsedMs(startedAt), event: "service_not_ready" });
      return Effect.succeed(errorResponse(503, "not_ready", "Service not ready"));
    }),
  );
}

function importPayload(
  request: HttpServerRequest.HttpServerRequest,
  config: AppConfigShape,
  store: HealthStoreShape,
  logger: RequestLoggerShape,
) {
  return Effect.gen(function* () {
    const startedAt = performance.now();
    const reject = (status: number, category: string, message: string, logCategory = category) => {
      logError(logger, startedAt, logCategory);
      return errorResponse(status, category, message);
    };

    if (!hasBearerToken(request, config.bearerToken)) {
      logError(logger, startedAt, "auth");
      return unauthorizedResponse();
    }

    const contentType = request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
    if (contentType !== "application/json") {
      return reject(400, "invalid_payload", "Content-Type must be application/json");
    }

    const rawBody = yield* request.text.pipe(
      Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(config.maxBodyBytes)),
      Effect.result,
    );
    if (Result.isFailure(rawBody)) {
      return Predicate.isTagged(rawBody.failure.reason, "RequestParseError") &&
        rawBody.failure.reason.reason === "BodyTooLarge"
        ? reject(413, "body_too_large", "Request body too large")
        : reject(400, "invalid_payload", "Could not read request body");
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody.success);
    } catch {
      return reject(400, "invalid_payload", "Invalid JSON", "invalid_json");
    }

    const decoded = yield* Schema.decodeUnknownEffect(HealthPayloadSchema)(parsed).pipe(
      Effect.result,
    );
    if (Result.isFailure(decoded)) {
      return reject(400, "invalid_payload", describeIssue(decoded.failure.issue));
    }

    const result = yield* store.importPayload(decoded.success, rawBody.success).pipe(Effect.result);
    if (Result.isFailure(result)) {
      return reject(500, "server_error", "Import failed");
    }

    const { counts, importId, sourceKey, status } = result.success;
    logger.info({
      counts,
      durationMs: elapsedMs(startedAt),
      event: "apple_health_import",
      importId,
      rangeEnd: decoded.success.range.end,
      rangeStart: decoded.success.range.start,
      sourceKey,
      status,
    });

    return jsonResponse(status === "created" ? 201 : 200, { counts, importId, ok: true, status });
  });
}

function query(
  request: HttpServerRequest.HttpServerRequest,
  config: AppConfigShape,
  store: HealthStoreShape,
  logger: RequestLoggerShape,
) {
  return Effect.gen(function* () {
    const startedAt = performance.now();
    if (!hasBearerToken(request, config.bearerToken)) {
      logError(logger, startedAt, "auth", "apple_health_query_error");
      return unauthorizedResponse();
    }

    const url = new URL(request.url, "http://localhost");
    const response = yield* runQuery(url, store).pipe(
      Effect.map((body) => jsonResponse(200, body)),
      Effect.catchTags({
        NotFoundError: (error) => Effect.succeed(errorResponse(404, "not_found", error.message)),
        QueryValidationError: (error) =>
          Effect.succeed(errorResponse(400, "invalid_query", error.message)),
      }),
    );

    logger.info({
      durationMs: elapsedMs(startedAt),
      event: "apple_health_query",
      method: request.method,
      path: url.pathname,
      status: response.status,
    });
    return response;
  });
}

function runQuery(
  url: URL,
  store: HealthStoreShape,
): Effect.Effect<object, StoreQueryError | NotFoundError> {
  const params = url.searchParams;
  const value = (name: string) => params.get(name) ?? undefined;

  return Effect.gen(function* () {
    const pagination: PaginationInput = {
      cursor: value("cursor"),
      limit: yield* parseLimit(params),
    };

    switch (url.pathname) {
      case "/apple-health/sources":
        return yield* store.listSources(pagination);
      case "/apple-health/imports":
        return yield* store.listImports({
          ...pagination,
          end: value("end"),
          sourceKey: value("sourceKey"),
          start: value("start"),
        });
      case "/apple-health/daily-metrics":
        return yield* store.listDailyMetrics({
          ...pagination,
          endDate: value("endDate"),
          metric: value("metric"),
          sourceKey: value("sourceKey"),
          startDate: value("startDate"),
        });
      case "/apple-health/samples":
        return yield* store.listSamples({
          ...pagination,
          end: value("end"),
          sourceKey: value("sourceKey"),
          start: value("start"),
          type: value("type"),
        });
      case "/apple-health/category-samples":
        return yield* store.listCategorySamples({
          ...pagination,
          end: value("end"),
          sourceKey: value("sourceKey"),
          start: value("start"),
          type: value("type"),
          value: value("value"),
        });
      case "/apple-health/workouts":
        return yield* store.listWorkouts({
          ...pagination,
          activityType: value("activityType"),
          end: value("end"),
          sourceKey: value("sourceKey"),
          start: value("start"),
        });
      case "/apple-health/sleep":
        return yield* store.listSleep({
          ...pagination,
          end: value("end"),
          sourceKey: value("sourceKey"),
          start: value("start"),
          value: value("value"),
        });
    }

    const importId = IMPORT_PAYLOAD_PATH.exec(url.pathname)?.[1];
    if (importId !== undefined) {
      return yield* store.getImportPayload(Number(importId));
    }
    return yield* new NotFoundError({ message: "Not found" });
  });
}

function parseLimit(
  params: URLSearchParams,
): Effect.Effect<number | undefined, QueryValidationError> {
  const raw = params.get("limit");
  if (raw === null) {
    return Effect.succeed(undefined);
  }
  if (!/^\d+$/u.test(raw)) {
    return Effect.fail(new QueryValidationError({ message: "limit must be a positive integer" }));
  }
  return Effect.succeed(Number(raw));
}

function logError(
  logger: RequestLoggerShape,
  startedAt: number,
  category: string,
  event = "apple_health_import_error",
): void {
  logger.error({ category, durationMs: elapsedMs(startedAt), event });
}

/** One-line message for the first validation issue, e.g. `samples[0].value: Expected number`. */
function describeIssue(issue: SchemaIssue.Issue): string {
  const first = formatIssues(issue).issues[0];
  if (!first) {
    return "Invalid payload";
  }
  const path = (first.path ?? [])
    .map((segment) => (typeof segment === "object" ? segment.key : segment))
    .reduce<string>(
      (joined, key) =>
        typeof key === "number"
          ? `${joined}[${key}]`
          : joined
            ? `${joined}.${String(key)}`
            : String(key),
      "",
    );
  return path ? `${path}: ${first.message}` : first.message;
}
