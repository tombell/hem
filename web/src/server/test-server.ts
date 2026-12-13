import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { Effect, Layer } from "effect";
import { HttpRouter, HttpServer } from "effect/http";

import type { AppConfigShape } from "./app-config.ts";
import { RequestLogger } from "./http/logger.ts";
import type { LogEvent } from "./http/logger.ts";
import { httpAppLayer } from "./server.ts";
import { makeDatabaseLayer } from "./sqlite.ts";
import { HealthStore, HealthStoreLayer } from "./store.ts";
import type { HealthStoreShape } from "./store.ts";

export const TEST_CONFIG: AppConfigShape = {
  bearerToken: "test-secret",
  dbPath: ":memory:",
  host: "127.0.0.1",
  maxBodyBytes: 5_242_880,
  mcpToken: undefined,
  port: 0,
  publicUrl: "https://hem.example.test",
  rateLimitMax: 1000,
  rateLimitWindowMs: 60_000,
};

export interface InjectOptions {
  readonly headers?: Record<string, string>;
  readonly method: string;
  readonly payload?: string;
  readonly url: string;
}

export interface TestResponse {
  readonly body: string;
  readonly headers: Record<string, string | undefined>;
  readonly json: <T = unknown>() => T;
  readonly statusCode: number;
}

export interface TestServer {
  readonly close: () => Promise<void>;
  /** A separate connection for asserting on, or adjusting, stored rows. */
  readonly db: DatabaseSync;
  readonly inject: (options: InjectOptions) => Promise<TestResponse>;
  readonly logs: Array<LogEvent>;
}

export async function createTestServer(
  overrides: Partial<AppConfigShape> = {},
  options: { readonly mapStore?: (store: HealthStoreShape) => HealthStoreShape } = {},
): Promise<TestServer> {
  const directory = mkdtempSync(join(tmpdir(), "hem-web-server-test-"));
  const config = { ...TEST_CONFIG, dbPath: join(directory, "hem.sqlite"), ...overrides };
  const logs: Array<LogEvent> = [];
  const mapStore = options.mapStore ?? ((store) => store);

  const storeLayer = Layer.effect(HealthStore, Effect.map(HealthStore, mapStore)).pipe(
    Layer.provide(HealthStoreLayer),
    Layer.provide(makeDatabaseLayer({ filename: config.dbPath })),
  );
  const app = httpAppLayer(config).pipe(
    Layer.provide(storeLayer),
    Layer.provide(
      Layer.succeed(RequestLogger, {
        error: (event) => logs.push(event),
        info: (event) => logs.push(event),
      }),
    ),
    Layer.provide(HttpServer.layerServices),
  );

  const { dispose, handler, ready } = HttpRouter.toWebHandler(app, { disableLogger: true });
  await ready();
  const db = new DatabaseSync(config.dbPath);

  return {
    close: async () => {
      db.close();
      await dispose();
      rmSync(directory, { force: true, recursive: true });
    },
    db,
    inject: async ({ headers = {}, method, payload, url }) => {
      const response = await handler(
        new Request(`http://localhost${url}`, { body: payload, headers, method }),
      );
      const body = await response.text();
      return {
        body,
        headers: Object.fromEntries(response.headers),
        json: <T>() => parseJson<T>(body),
        statusCode: response.status,
      };
    },
    logs,
  };
}

// Tests name the response shape they expect, as Fastify's inject API did.
function parseJson<T>(body: string): T {
  // eslint-disable-next-line typescript/no-unsafe-type-assertion
  return JSON.parse(body) as T;
}
