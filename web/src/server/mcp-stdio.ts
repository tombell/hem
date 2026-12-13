import { NodeRuntime, NodeStdio } from "@effect/platform-node";
import { Layer, Logger } from "effect";
import { McpServer } from "effect/ai";

import { DEFAULT_DB_PATH } from "./app-config.ts";
import { loadEnvFiles } from "./env.ts";
import { StderrRequestLoggerLayer } from "./http/logger.ts";
import { MCP_PROTOCOLS, McpRegistrations, mcpServerInfo } from "./mcp/server.ts";
import { makeDatabaseLayer } from "./sqlite.ts";
import { HealthStoreLayer } from "./store.ts";

/**
 * Local MCP server over stdio for clients that launch it as a subprocess.
 * Opens the database read-only and needs no tokens. Stdout carries only protocol messages.
 */
export function stdioServerLayer(dbPath: string) {
  return McpServer.layerStdio({
    ...mcpServerInfo,
    onStdinEnd: "interrupt",
    protocols: MCP_PROTOCOLS,
    registrations: McpRegistrations,
  }).pipe(
    Layer.provide(NodeStdio.layer),
    Layer.provide(HealthStoreLayer),
    Layer.provide(makeDatabaseLayer({ filename: dbPath, readonly: true })),
    Layer.provide(StderrRequestLoggerLayer),
    Layer.provide(Layer.succeed(Logger.LogToStderr, true)),
  );
}

if (import.meta.main) {
  // Look for .env files from this package rather than the client's working directory.
  const env = loadEnvFiles(import.meta.dirname);
  const dbPath = env.HERMES_HEALTH_DB_PATH?.trim() || DEFAULT_DB_PATH;
  NodeRuntime.runMain(Layer.launch(stdioServerLayer(dbPath)));
}
