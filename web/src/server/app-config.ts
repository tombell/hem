import { resolve } from "node:path";

import { Config, ConfigProvider, Context, Data, Effect, Layer, Option } from "effect";

import { loadEnvFiles } from "./env.ts";
import type { Env } from "./env.ts";

export class AppConfigError extends Data.TaggedError("AppConfigError")<{
  readonly message: string;
}> {}

export interface AppConfigShape {
  readonly bearerToken: string;
  readonly dbPath: string;
  readonly host: string;
  readonly maxBodyBytes: number;
  readonly mcpToken: string | undefined;
  readonly port: number;
  readonly publicUrl: string;
  readonly rateLimitMax: number;
  readonly rateLimitWindowMs: number;
}

export class AppConfig extends Context.Service<AppConfig, AppConfigShape>()("hem/AppConfig") {}

export const DEFAULT_DB_PATH = resolve(import.meta.dirname, "../../data/hem.sqlite");
const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_MAX_BODY_BYTES = 5_242_880;
const DEFAULT_PORT = 3000;
const DEFAULT_RATE_LIMIT_MAX = 300;
const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000;
const MAX_RATE_LIMIT = 100_000;
const MAX_RATE_LIMIT_WINDOW_MS = 86_400_000;

export const AppConfigEffect: Effect.Effect<AppConfigShape, AppConfigError> = Effect.gen(
  function* () {
    const bearerToken = (yield* readOptionalString("HERMES_HEALTH_BEARER_TOKEN"))?.trim();
    if (!bearerToken) {
      return yield* new AppConfigError({ message: "HERMES_HEALTH_BEARER_TOKEN is required" });
    }

    const mcpToken = (yield* readOptionalString("HERMES_HEALTH_MCP_TOKEN"))?.trim() || undefined;
    if (mcpToken === bearerToken) {
      return yield* new AppConfigError({
        message: "HERMES_HEALTH_MCP_TOKEN must differ from HERMES_HEALTH_BEARER_TOKEN",
      });
    }

    const dbPath = (yield* readOptionalString("HERMES_HEALTH_DB_PATH"))?.trim() || DEFAULT_DB_PATH;
    const host = (yield* readOptionalString("HOST"))?.trim() || DEFAULT_HOST;
    const maxBodyBytes = yield* readPositiveInteger(
      "HERMES_HEALTH_MAX_BODY_BYTES",
      DEFAULT_MAX_BODY_BYTES,
    );
    const port = yield* readPositiveInteger("PORT", DEFAULT_PORT, 65_535);
    const publicUrl = yield* readPublicUrl();
    const rateLimitMax = yield* readPositiveInteger(
      "HERMES_HEALTH_RATE_LIMIT_MAX",
      DEFAULT_RATE_LIMIT_MAX,
      MAX_RATE_LIMIT,
    );
    const rateLimitWindowMs = yield* readPositiveInteger(
      "HERMES_HEALTH_RATE_LIMIT_WINDOW_MS",
      DEFAULT_RATE_LIMIT_WINDOW_MS,
      MAX_RATE_LIMIT_WINDOW_MS,
    );

    return {
      bearerToken,
      dbPath,
      host,
      maxBodyBytes,
      mcpToken,
      port,
      publicUrl,
      rateLimitMax,
      rateLimitWindowMs,
    };
  },
);

export const AppConfigLayer: Layer.Layer<AppConfig, AppConfigError> = Layer.effect(
  AppConfig,
  AppConfigEffect,
);

export function appConfigLayerFromEnv(
  env: Env = loadEnvFiles(),
): Layer.Layer<AppConfig, AppConfigError> {
  return AppConfigLayer.pipe(
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord(env))),
  );
}

export function loadAppConfig(
  env: Env = loadEnvFiles(),
): Effect.Effect<AppConfigShape, AppConfigError> {
  return AppConfigEffect.pipe(
    Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord(env))),
  );
}

function readOptionalString(name: string): Effect.Effect<string | undefined, AppConfigError> {
  return Effect.gen(function* () {
    return Option.getOrUndefined(yield* Config.option(Config.String(name)));
  }).pipe(Effect.mapError((error) => new AppConfigError({ message: error.message })));
}

function readPositiveInteger(
  name: string,
  defaultValue: number,
  maximum = Number.MAX_SAFE_INTEGER,
): Effect.Effect<number, AppConfigError> {
  return Effect.gen(function* () {
    const raw = yield* readOptionalString(name);
    if (raw === undefined || raw.trim() === "") {
      return defaultValue;
    }

    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value <= 0 || value > maximum) {
      return yield* new AppConfigError({
        message: `${name} must be an integer between 1 and ${maximum}`,
      });
    }

    return value;
  });
}

function readPublicUrl(): Effect.Effect<string, AppConfigError> {
  return Effect.gen(function* () {
    const raw = yield* readOptionalString("HERMES_HEALTH_PUBLIC_URL");
    const value = raw?.trim() || "/";
    if (value.startsWith("/") && !value.startsWith("//")) {
      const parsed = new URL(value, "http://localhost");
      if (!parsed.search && !parsed.hash) {
        return value;
      }
    } else {
      try {
        const parsed = new URL(value);
        if (
          (parsed.protocol === "http:" || parsed.protocol === "https:") &&
          !parsed.username &&
          !parsed.password &&
          !parsed.search &&
          !parsed.hash
        ) {
          return value;
        }
      } catch {
        // Fall through to the consistent configuration error below.
      }
    }

    return yield* new AppConfigError({
      message:
        "HERMES_HEALTH_PUBLIC_URL must be an HTTP(S) URL or absolute path without credentials, query, or fragment",
    });
  });
}
