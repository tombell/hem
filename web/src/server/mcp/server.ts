import { Effect, Exit, Layer, Schema } from "effect";
import { McpProtocol, McpServer } from "effect/ai";

import pkg from "../../../package.json" with { type: "json" };
import { elapsedMs, RequestLogger } from "../http/logger.ts";
import { HealthStore } from "../store.ts";
import { HemToolkit, HemToolkitHandlers } from "./toolkit.ts";

export const MCP_SERVER_NAME = "hem";
export const MCP_PATH = "/mcp";

/** Newest first; sessionless 2026-07-28 plus the stateful revisions current clients speak. */
export const MCP_PROTOCOLS = [
  McpProtocol.v2026_07_28,
  McpProtocol.v2025_11_25,
  McpProtocol.v2025_06_18,
  McpProtocol.v2025_03_26,
] as const;

export const MCP_INSTRUCTIONS = `Read-only access to Apple Health data exported by the Hem iOS app.

- Call get_data_catalog first. It lists each source (sourceKey), its date coverage and time zone, and which metrics, sample types, workouts, and sleep stages exist.
- The same activity can be recorded by several sources (for example iPhone and Apple Watch). Filter to one sourceKey per metric to avoid double counting.
- Missing days are gaps in the export, not zero values.
- Keep units separate; never add values recorded in different units.
- Sleep intervals can overlap (inBed usually overlaps asleep stages). Use get_sleep_summary rather than summing raw intervals.
- Prefer the summary tools. Record tools return pages; pass nextCursor to continue while hasMore is true.
- Dates are YYYY-MM-DD and timestamps are RFC 3339. This is personal health data: summarize, and do not quote more raw records than the user needs.`;

const CatalogResource = Layer.unwrap(
  Effect.gen(function* () {
    const store = yield* HealthStore;
    return McpServer.resource({
      content: store.getDataCatalog().pipe(
        Effect.map((catalog) => JSON.stringify(catalog, null, 2)),
        Effect.orDie,
      ),
      description:
        "Sources, coverage, and available data types. Same as the get_data_catalog tool.",
      mimeType: "application/json",
      name: "Health data catalog",
      uri: "hem://catalog",
    });
  }),
);

const optionalText = (description: string) =>
  Schema.optionalKey(Schema.String.annotate({ description }));

const WeeklyReviewPrompt = McpServer.prompt({
  content: ({ endDate, sourceKey }) =>
    Effect.succeed(
      [
        `Review my health data for the 7 days ending ${endDate ?? "on the latest day with data"}.`,
        sourceKey === undefined
          ? "Call get_data_catalog first and pick one sourceKey per metric so nothing is counted twice."
          : `Use sourceKey ${sourceKey}. Call get_data_catalog first to confirm its coverage.`,
        "Use get_daily_metrics_summary, get_workout_summary, and get_sleep_summary for that week and the week before it.",
        "Report activity, workouts, sleep, and any notable changes week over week. Call out missing days as gaps rather than zeros, and keep units separate.",
      ].join("\n"),
    ),
  description: "Summarize the last week of activity, workouts, and sleep against the week before.",
  name: "weekly_health_review",
  parameters: {
    endDate: optionalText(
      "Last day of the week, YYYY-MM-DD. Defaults to the latest day with data.",
    ),
    sourceKey: optionalText("sourceKey to review. Defaults to choosing from the catalog."),
  },
});

const SleepReviewPrompt = McpServer.prompt({
  content: ({ days, sourceKey }) =>
    Effect.succeed(
      [
        `Review my sleep over the last ${days ?? "14"} nights with data.`,
        sourceKey === undefined
          ? "Call get_data_catalog first and pick the source with sleep stages."
          : `Use sourceKey ${sourceKey}.`,
        "Use get_sleep_summary. Stage intervals can overlap, so rely on its per-stage minutes and hasOverlaps flag instead of adding raw intervals.",
        "Report typical bedtime, wake time, time asleep, stage balance, and consistency, and point out nights that stand out.",
      ].join("\n"),
    ),
  description: "Review recent sleep timing, duration, stages, and consistency.",
  name: "sleep_review",
  parameters: {
    days: optionalText("Number of nights to review. Defaults to 14."),
    sourceKey: optionalText("sourceKey to review. Defaults to choosing from the catalog."),
  },
});

/** Logs method, target, outcome, and duration for each MCP call. Never logs arguments or results. */
const RequestLogging = McpServer.middleware(
  Effect.gen(function* () {
    const logger = yield* RequestLogger;
    return (effect, { method, target }) => {
      const startedAt = performance.now();
      return effect.pipe(
        Effect.onExit((exit) =>
          Effect.sync(() =>
            logger.info({
              durationMs: elapsedMs(startedAt),
              event: "mcp_request",
              method,
              outcome: Exit.isSuccess(exit) ? "ok" : "error",
              target,
            }),
          ),
        ),
      );
    };
  }),
);

/** Tools, resources, and prompts; requires `HealthStore` and `RequestLogger`. */
export const McpRegistrations = Layer.mergeAll(
  McpServer.toolkit(HemToolkit).pipe(Layer.provide(HemToolkitHandlers)),
  CatalogResource,
  WeeklyReviewPrompt,
  SleepReviewPrompt,
).pipe(Layer.provide(RequestLogging.layer));

export const mcpServerInfo = {
  instructions: MCP_INSTRUCTIONS,
  name: MCP_SERVER_NAME,
  version: pkg.version,
} as const;

/** Streamable HTTP endpoint at `/mcp`. Authentication is enforced by the HTTP middleware. */
export const mcpHttpLayer = McpServer.layerHttp({
  ...mcpServerInfo,
  allowSessionTermination: true,
  path: MCP_PATH,
  protocols: MCP_PROTOCOLS,
  registrations: McpRegistrations,
});
