import { Effect } from "effect";
import { describe, expect, test } from "vitest";

import { loadAppConfig } from "./app-config.ts";
import type { Env } from "./env.ts";

const REQUIRED_ENV = { HERMES_HEALTH_BEARER_TOKEN: "test-secret" };

function load(env: Env) {
  return Effect.runSync(loadAppConfig(env));
}

function loadError(env: Env): string {
  return Effect.runSync(Effect.flip(loadAppConfig(env))).message;
}

describe("loadAppConfig", () => {
  test("loads bounded defaults with MCP disabled", () => {
    expect(load(REQUIRED_ENV)).toMatchObject({
      bearerToken: "test-secret",
      host: "127.0.0.1",
      maxBodyBytes: 5_242_880,
      mcpToken: undefined,
      port: 3000,
      publicUrl: "/",
      rateLimitMax: 300,
      rateLimitWindowMs: 60_000,
    });
  });

  test("requires a bearer token", () => {
    expect(loadError({ HERMES_HEALTH_BEARER_TOKEN: "  " })).toBe(
      "HERMES_HEALTH_BEARER_TOKEN is required",
    );
  });

  test("enables MCP only with a token distinct from the bearer token", () => {
    expect(load({ ...REQUIRED_ENV, HERMES_HEALTH_MCP_TOKEN: " mcp-secret " }).mcpToken).toBe(
      "mcp-secret",
    );
    expect(load({ ...REQUIRED_ENV, HERMES_HEALTH_MCP_TOKEN: "" }).mcpToken).toBeUndefined();
    expect(loadError({ ...REQUIRED_ENV, HERMES_HEALTH_MCP_TOKEN: "test-secret" })).toBe(
      "HERMES_HEALTH_MCP_TOKEN must differ from HERMES_HEALTH_BEARER_TOKEN",
    );
  });

  test("accepts absolute HTTP URLs and absolute paths", () => {
    expect(
      load({ ...REQUIRED_ENV, HERMES_HEALTH_PUBLIC_URL: "https://hem.example.test/api" }).publicUrl,
    ).toBe("https://hem.example.test/api");
    expect(load({ ...REQUIRED_ENV, HERMES_HEALTH_PUBLIC_URL: "/api" }).publicUrl).toBe("/api");
  });

  test.each([
    ["PORT", "0"],
    ["PORT", "65536"],
    ["PORT", "1.5"],
    ["HERMES_HEALTH_MAX_BODY_BYTES", "9007199254740992"],
    ["HERMES_HEALTH_RATE_LIMIT_MAX", "100001"],
    ["HERMES_HEALTH_RATE_LIMIT_WINDOW_MS", "86400001"],
  ])("rejects invalid integer bound for %s", (name, value) => {
    expect(loadError({ ...REQUIRED_ENV, [name]: value })).toContain(name);
  });

  test.each([
    "relative/path",
    "//example.test/api",
    "ftp://example.test/api",
    "https://user:secret@example.test/api",
    "https://example.test/api?secret=value",
    "https://example.test/api#fragment",
  ])("rejects unsafe public URL %s", (publicUrl) => {
    expect(loadError({ ...REQUIRED_ENV, HERMES_HEALTH_PUBLIC_URL: publicUrl })).toContain(
      "HERMES_HEALTH_PUBLIC_URL",
    );
  });
});
