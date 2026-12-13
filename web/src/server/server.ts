import { createServer } from "node:http";

import { NodeHttpServer, NodeRuntime } from "@effect/platform-node";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServer } from "effect/http";

import { AppConfig, appConfigLayerFromEnv } from "./app-config.ts";
import type { AppConfigShape } from "./app-config.ts";
import { ConsoleRequestLoggerLayer, RequestLogger } from "./http/logger.ts";
import { httpMiddlewareLayer } from "./http/middleware.ts";
import { httpRoutesLayer } from "./http/routes.ts";
import { mcpHttpLayer } from "./mcp/server.ts";
import { DatabaseLayer } from "./sqlite.ts";
import { HealthStoreLayer } from "./store.ts";

/**
 * Routes and middleware for the HTTP server; requires `HealthStore` and `RequestLogger`.
 * The MCP endpoint is mounted only when an MCP token is configured.
 */
export function httpAppLayer(config: AppConfigShape) {
  const routes = Layer.mergeAll(httpRoutesLayer(config), httpMiddlewareLayer(config));
  return config.mcpToken === undefined ? routes : Layer.merge(routes, mcpHttpLayer);
}

const ServerStartedLog = Layer.effectDiscard(
  Effect.gen(function* () {
    const config = yield* AppConfig;
    const logger = yield* RequestLogger;
    const server = yield* HttpServer.HttpServer;
    logger.info({
      address: HttpServer.formatAddress(server.address),
      dbPath: config.dbPath,
      event: "server_started",
      mcp: config.mcpToken !== undefined,
    });
  }),
);

export const mainLayer = () =>
  Layer.unwrap(
    Effect.map(AppConfig, (config) =>
      Layer.mergeAll(
        HttpRouter.serve(httpAppLayer(config), { disableListenLog: true, disableLogger: true }),
        ServerStartedLog,
      ).pipe(
        Layer.provide(NodeHttpServer.layer(createServer, { host: config.host, port: config.port })),
      ),
    ),
  ).pipe(
    Layer.provide(HealthStoreLayer),
    Layer.provide(DatabaseLayer),
    Layer.provide(ConsoleRequestLoggerLayer),
    Layer.provideMerge(appConfigLayerFromEnv()),
  );

if (import.meta.main) {
  NodeRuntime.runMain(Layer.launch(mainLayer()));
}
