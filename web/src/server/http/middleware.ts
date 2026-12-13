import { Effect, Option } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import type { AppConfigShape } from "../app-config.ts";
import { MCP_PATH } from "../mcp/server.ts";
import { errorResponse, hasBearerToken, requestPath, unauthorizedResponse } from "./responses.ts";

interface RateLimitWindow {
  count: number;
  resetAt: number;
}

export interface RateLimitDecision {
  readonly allowed: boolean;
  readonly retryAfterSeconds: number;
}

/** Fixed-window, per-client request limiter kept in memory. */
export function makeRateLimiter(max: number, windowMs: number) {
  const windows = new Map<string, RateLimitWindow>();
  let nextSweepAt = 0;

  return (key: string, now: number): RateLimitDecision => {
    if (now >= nextSweepAt) {
      for (const [windowKey, window] of windows) {
        if (window.resetAt <= now) {
          windows.delete(windowKey);
        }
      }
      nextSweepAt = now + windowMs;
    }

    let window = windows.get(key);
    if (!window || window.resetAt <= now) {
      window = { count: 0, resetAt: now + windowMs };
      windows.set(key, window);
    }
    window.count += 1;

    return {
      allowed: window.count <= max,
      retryAfterSeconds: Math.max(1, Math.ceil((window.resetAt - now) / 1000)),
    };
  };
}

function needsNoStore(path: string): boolean {
  return (
    path.startsWith("/apple-health/") ||
    path === "/health" ||
    path === "/ready" ||
    path === MCP_PATH
  );
}

/**
 * Applies to every route: per-client rate limiting, security headers, and MCP authentication.
 * `/mcp` accepts only the MCP token, never the import bearer token.
 */
export function httpMiddlewareLayer(config: AppConfigShape) {
  return HttpRouter.middleware(
    Effect.sync(() => {
      const checkRateLimit = makeRateLimiter(config.rateLimitMax, config.rateLimitWindowMs);

      return (httpEffect) =>
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const path = requestPath(request);
          const clientKey = Option.getOrElse(request.remoteAddress, () => "unknown");
          const limit = checkRateLimit(clientKey, Date.now());

          const mcpToken = path === MCP_PATH ? config.mcpToken : undefined;

          const response = !limit.allowed
            ? errorResponse(429, "rate_limit", "Rate limit exceeded", {
                "Retry-After": String(limit.retryAfterSeconds),
              })
            : mcpToken !== undefined && !hasBearerToken(request, mcpToken)
              ? unauthorizedResponse()
              : yield* httpEffect;

          const withNosniff = HttpServerResponse.setHeader(
            response,
            "X-Content-Type-Options",
            "nosniff",
          );
          return needsNoStore(path)
            ? HttpServerResponse.setHeader(withNosniff, "Cache-Control", "no-store")
            : withNosniff;
        });
    }),
    { global: true },
  );
}
