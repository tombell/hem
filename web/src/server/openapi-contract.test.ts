import { Effect, Exit, Schema } from "effect";
import type { SchemaAST } from "effect";
import { HttpApi, HttpApiSchema } from "effect/http-api";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { HemApi, openApiDocument } from "./http/api.ts";
import { samplePayloads } from "./sample-data.ts";
import { createTestServer } from "./test-server.ts";
import type { TestResponse, TestServer } from "./test-server.ts";

type Responses = ReadonlyMap<number, ReadonlyArray<Schema.Top>>;

const declaredResponses = new Map<string, Responses>();
HttpApi.reflect(HemApi, {
  onEndpoint({ endpoint, errors, successes }) {
    declaredResponses.set(
      `${endpoint.method} ${endpoint.path}`,
      new Map([...successes, ...errors]),
    );
  },
  onGroup() {},
});

const payloads = samplePayloads({ days: 14, now: new Date("2026-06-24T12:00:00Z") });

let server: TestServer;

beforeEach(async () => {
  server = await createTestServer();
});

afterEach(async () => {
  await server.close();
});

describe("OpenAPI contract", () => {
  test("generated document resolves every local reference", () => {
    for (const reference of collectReferences(openApiDocument)) {
      const target = reference
        .slice(2)
        .split("/")
        .reduce<unknown>(
          (node, key) =>
            typeof node === "object" && node !== null
              ? new Map(Object.entries(node)).get(key)
              : undefined,
          openApiDocument,
        );
      expect(target, reference).toBeDefined();
    }
  });

  test("runtime responses match the declared schemas", async () => {
    const imported = [];
    for (const payload of payloads) {
      imported.push(await request("POST", "/apple-health/import", payload));
    }
    expect(imported[0].statusCode).toBe(201);
    expectDeclared("POST", "/apple-health/import", imported[0]);
    const duplicate = await request("POST", "/apple-health/import", payloads[0]);
    expect(duplicate.statusCode).toBe(200);
    expectDeclared("POST", "/apple-health/import", duplicate);
    const importId = imported[0].json<{ importId: number }>().importId;

    const lists: Array<[path: string, key: string]> = [
      ["/apple-health/sources", "sources"],
      ["/apple-health/imports", "imports"],
      ["/apple-health/daily-metrics", "dailyMetrics"],
      ["/apple-health/samples", "samples"],
      ["/apple-health/category-samples", "categorySamples"],
      ["/apple-health/workouts", "workouts"],
      ["/apple-health/sleep", "sleep"],
    ];
    for (const [path, key] of lists) {
      const response = await request("GET", path);
      expect(response.statusCode, path).toBe(200);
      expect(response.json<Record<string, Array<unknown>>>()[key], path).not.toHaveLength(0);
      expectDeclared("GET", path, response);
    }

    const cases: Array<[path: string, url: string, status: number]> = [
      ["/health", "/health", 200],
      ["/ready", "/ready", 200],
      ["/openapi.json", "/openapi.json", 200],
      ["/apple-health/import/test", "/apple-health/import/test", 200],
      ["/apple-health/imports/:id/payload", `/apple-health/imports/${importId}/payload`, 200],
      ["/apple-health/imports/:id/payload", "/apple-health/imports/999/payload", 404],
      ["/apple-health/samples", "/apple-health/samples?limit=0", 400],
    ];
    for (const [path, url, status] of cases) {
      const response = await request("GET", url);
      expect(response.statusCode, url).toBe(status);
      expectDeclared("GET", path, response);
    }

    const unauthorized = await server.inject({ method: "GET", url: "/apple-health/samples" });
    expect(unauthorized.statusCode).toBe(401);
    expectDeclared("GET", "/apple-health/samples", unauthorized);

    const invalidPayload = await request("POST", "/apple-health/import", { schemaVersion: 2 });
    expect(invalidPayload.statusCode).toBe(400);
    expectDeclared("POST", "/apple-health/import", invalidPayload);
  });

  test("not-ready response matches the declared schema", async () => {
    await server.close();
    server = await createTestServer(
      {},
      { mapStore: (store) => ({ ...store, checkReady: () => Effect.die(new Error("closed")) }) },
    );

    const response = await request("GET", "/ready");
    expect(response.statusCode).toBe(503);
    expectDeclared("GET", "/ready", response);
  });

  test("rate-limit response matches the declared schema and headers", async () => {
    await server.close();
    server = await createTestServer({ rateLimitMax: 1 });

    await request("GET", "/health");
    const limited = await request("GET", "/health");

    expect(limited.statusCode).toBe(429);
    expectDeclared("GET", "/health", limited);
  });
});

function request(method: "GET" | "POST", url: string, payload?: unknown): Promise<TestResponse> {
  const authorization = "Bearer test-secret";
  return server.inject({
    headers:
      payload === undefined
        ? { authorization }
        : { authorization, "content-type": "application/json" },
    method,
    payload: payload === undefined ? undefined : JSON.stringify(payload),
    url,
  });
}

/** Decodes the body (and any declared headers) with a schema the API declares for this status. */
function expectDeclared(method: string, path: string, response: TestResponse): void {
  const label = `${method} ${path} ${response.statusCode}`;
  const schemas = declaredResponses.get(`${method} ${path}`)?.get(response.statusCode);
  expect(schemas, `${label} is not declared`).toBeDefined();

  const failures = (schemas ?? []).map((schema) => {
    const body = HttpApiSchema.isWithHeaders(schema) ? schema.schema : schema;
    const decoded = decode(body, response.json(), { onExcessProperty: "error" });
    if (Exit.isFailure(decoded)) {
      return String(decoded.cause);
    }
    if (HttpApiSchema.isWithHeaders(schema)) {
      const headers = decode(schema.headers, response.headers);
      return Exit.isFailure(headers) ? String(headers.cause) : undefined;
    }
    return undefined;
  });
  expect(
    failures.some((failure) => failure === undefined),
    `${label}\n${failures.join("\n")}`,
  ).toBe(true);
}

// Response schemas need no decoding services, but reflection widens them to `Schema.Top`.
function decode(schema: Schema.Top, input: unknown, options?: SchemaAST.ParseOptions) {
  return Schema.decodeUnknownExit(Schema.make<Schema.Codec<unknown>>(schema.ast))(input, options);
}

function collectReferences(value: unknown): Array<string> {
  if (typeof value !== "object" || value === null) {
    return [];
  }
  return Object.entries(value).flatMap(([key, entry]) =>
    key === "$ref" && typeof entry === "string" ? [entry] : collectReferences(entry),
  );
}
