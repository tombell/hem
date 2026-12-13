import { Effect, Layer, Schema } from "effect";
import { McpProtocol, McpTest } from "effect/ai";
import { classifySqliteError, SqlError } from "effect/sql/SqlError";
import { describe, expect, test } from "vitest";

import type { LogEvent } from "../http/logger.ts";
import { RequestLogger } from "../http/logger.ts";
import { samplePayloads } from "../sample-data.ts";
import { SamplesPageSchema } from "../schema.ts";
import { makeDatabaseLayer } from "../sqlite.ts";
import { HealthStore, HealthStoreLayer } from "../store.ts";
import type { HealthStoreShape } from "../store.ts";
import { McpRegistrations } from "./server.ts";

const NOW = new Date("2026-11-05T09:30:00Z");

type Client = Effect.Success<ReturnType<typeof makeClient>>;

const makeClient = () =>
  McpTest.makeClient(McpRegistrations, { protocols: [McpProtocol.v2025_11_25] });

/** Runs `body` against an MCP client backed by an in-memory database seeded with sample data. */
function withClient<A>(
  body: (client: Client, store: HealthStoreShape) => Effect.Effect<A, unknown>,
  options: { readonly mapStore?: (store: HealthStoreShape) => HealthStoreShape } = {},
): Promise<{ logs: Array<LogEvent>; result: A }> {
  const logs: Array<LogEvent> = [];
  const store = Layer.effect(
    HealthStore,
    Effect.gen(function* () {
      const real = yield* HealthStore;
      for (const payload of samplePayloads({ days: 60, now: NOW })) {
        yield* real.importPayload(payload, JSON.stringify(payload));
      }
      return options.mapStore ? options.mapStore(real) : real;
    }),
  ).pipe(
    Layer.provide(HealthStoreLayer),
    Layer.provide(makeDatabaseLayer({ filename: ":memory:" })),
  );

  return Effect.gen(function* () {
    const client = yield* makeClient();
    const result = yield* body(client, yield* HealthStore);
    return { logs, result };
  }).pipe(
    Effect.scoped,
    Effect.provide(store),
    Effect.provide(
      Layer.succeed(RequestLogger, { error: (e) => logs.push(e), info: (e) => logs.push(e) }),
    ),
    Effect.runPromise,
  );
}

function text(result: { readonly content: ReadonlyArray<unknown> }): string {
  const [first] = result.content;
  return typeof first === "object" && first !== null && "text" in first ? String(first.text) : "";
}

describe("MCP tools", () => {
  test("lists only read-only query tools with input and output schemas", async () => {
    const { result } = await withClient((client) => client.listTools());

    expect(result.tools.map((tool) => tool.name).toSorted()).toEqual([
      "get_category_samples",
      "get_daily_metrics",
      "get_daily_metrics_summary",
      "get_data_catalog",
      "get_samples",
      "get_samples_summary",
      "get_sleep",
      "get_sleep_summary",
      "get_workout_summary",
      "get_workouts",
      "list_imports",
    ]);
    for (const tool of result.tools) {
      expect(tool.annotations).toMatchObject({
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: true,
      });
      expect(tool.outputSchema).toBeDefined();
      expect(JSON.stringify(tool)).not.toMatch(/raw_?json|rawJson/i);
    }
  });

  test("returns the same summaries as the store as structured content", async () => {
    const { result } = await withClient((client, store) =>
      Effect.gen(function* () {
        const input = { endDate: "2026-11-05", startDate: "2026-10-30" };
        const called = yield* client.callTool({
          arguments: input,
          name: "get_daily_metrics_summary",
        });
        return { called, expected: yield* store.summarizeDailyMetrics(input) };
      }),
    );

    expect(result.called.isError).toBeFalsy();
    expect(result.called.structuredContent).toEqual(structuredClone(result.expected));
    expect(result.expected.summaries.length).toBeGreaterThan(0);
  });

  test("pages records with a smaller default and maximum than the HTTP API", async () => {
    const { result } = await withClient((client) =>
      Effect.gen(function* () {
        const first = yield* client.callTool({ arguments: {}, name: "get_samples" });
        const page = Schema.decodeUnknownSync(SamplesPageSchema)(first.structuredContent);
        const second = yield* client.callTool({
          arguments: { cursor: page.nextCursor ?? "" },
          name: "get_samples",
        });
        const tooLarge = yield* client.callTool({ arguments: { limit: 501 }, name: "get_samples" });
        return { first: page, second, tooLarge };
      }),
    );

    expect(result.first.samples).toHaveLength(100);
    expect(result.first.hasMore).toBe(true);
    expect(result.second.isError).toBeFalsy();
    expect(result.tooLarge.isError).toBe(true);
    expect(text(result.tooLarge)).toBe("limit must be between 1 and 500");
  });

  test("reports invalid queries as tool errors the agent can correct", async () => {
    const { result } = await withClient((client) =>
      Effect.all([
        client.callTool({
          arguments: { endDate: "2026-01-01", startDate: "2026-02-01" },
          name: "get_sleep_summary",
        }),
        client.callTool({ arguments: { startDate: 5 }, name: "get_daily_metrics_summary" }),
      ]),
    );

    const [invalidRange, invalidInput] = result;
    expect(invalidRange.isError).toBe(true);
    expect(text(invalidRange)).toBe("endDate must be on or after startDate");
    expect(invalidInput.isError).toBe(true);
  });

  test("hides database error details", async () => {
    const sqlError = new SqlError({
      reason: classifySqliteError(new Error("disk I/O error at /secret/hem.sqlite"), {
        message: "disk I/O error at /secret/hem.sqlite",
        operation: "execute",
      }),
    });
    const { result } = await withClient(
      (client) => client.callTool({ arguments: {}, name: "get_workouts" }),
      { mapStore: (store) => ({ ...store, listWorkouts: () => Effect.fail(sqlError) }) },
    );

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).not.toContain("/secret/");
  });

  test("logs the method and target without arguments or results", async () => {
    const { logs } = await withClient((client) =>
      client.callTool({ arguments: { sourceKey: "secret-source-key" }, name: "get_workouts" }),
    );

    expect(logs).toEqual([
      {
        durationMs: expect.any(Number),
        event: "mcp_request",
        method: "tools/call",
        outcome: "ok",
        target: "get_workouts",
      },
    ]);
  });
});

describe("MCP resources and prompts", () => {
  test("serves the data catalog as a JSON resource", async () => {
    const { result } = await withClient((client, store) =>
      Effect.gen(function* () {
        const listed = yield* client.listResources();
        const read = yield* client.readResource({ uri: "hem://catalog" });
        return { catalog: yield* store.getDataCatalog(), listed, read };
      }),
    );

    expect(result.listed.resources.map((resource) => resource.uri)).toEqual(["hem://catalog"]);
    const [content] = result.read.contents;
    expect(content).toMatchObject({ mimeType: "application/json", uri: "hem://catalog" });
    expect(JSON.parse("text" in content ? content.text : "")).toEqual(
      structuredClone(result.catalog),
    );
  });

  test("offers review prompts that use the chosen source", async () => {
    const { result } = await withClient((client) =>
      Effect.gen(function* () {
        const listed = yield* client.listPrompts();
        const weekly = yield* client.getPrompt({
          arguments: { endDate: "2026-11-01", sourceKey: "source-a" },
          name: "weekly_health_review",
        });
        return { listed, weekly };
      }),
    );

    expect(result.listed.prompts.map((prompt) => prompt.name).toSorted()).toEqual([
      "sleep_review",
      "weekly_health_review",
    ]);
    const message = JSON.stringify(result.weekly.messages);
    expect(message).toContain("7 days ending 2026-11-01");
    expect(message).toContain("Use sourceKey source-a");
  });
});
