import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect, Layer, Schema } from "effect";
import { afterEach, describe, expect, test } from "vitest";

import { makeDatabaseLayer } from "../sqlite.ts";
import { createTestServer, TEST_CONFIG } from "../test-server.ts";
import type { TestServer } from "../test-server.ts";

const MCP_TOKEN = "mcp-secret";
const INITIALIZE = JSON.stringify({
  id: 1,
  jsonrpc: "2.0",
  method: "initialize",
  params: {
    capabilities: {},
    clientInfo: { name: "test", version: "0" },
    protocolVersion: "2025-11-25",
  },
});
const JsonRpcResponse = Schema.fromJsonString(
  Schema.Struct({ id: Schema.Number, result: Schema.Record(Schema.String, Schema.Unknown) }),
);
const MCP_HEADERS = {
  accept: "application/json, text/event-stream",
  "content-type": "application/json",
};

describe("HTTP /mcp", () => {
  let server: TestServer | undefined;

  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  const initialize = (headers: Record<string, string> = {}) =>
    server!.inject({
      headers: { ...MCP_HEADERS, ...headers },
      method: "POST",
      payload: INITIALIZE,
      url: "/mcp",
    });

  test("is not mounted without an MCP token", async () => {
    server = await createTestServer();

    const response = await initialize({ authorization: `Bearer ${TEST_CONFIG.bearerToken}` });

    expect(response.statusCode).toBe(404);
  });

  test("accepts only the MCP token", async () => {
    server = await createTestServer({ mcpToken: MCP_TOKEN });

    const rejected: Array<Record<string, string>> = [
      {},
      { authorization: `Bearer ${TEST_CONFIG.bearerToken}` },
    ];
    for (const headers of rejected) {
      const response = await initialize(headers);
      expect(response.statusCode).toBe(401);
      expect(response.headers["www-authenticate"]).toBe('Bearer realm="hem-web"');
    }

    const response = await initialize({ authorization: `Bearer ${MCP_TOKEN}` });
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.headers["mcp-session-id"]).toEqual(expect.any(String));
    expect(response.json()).toMatchObject({ result: { serverInfo: { name: "hem" } } });
  });

  test("rejects browser requests from other origins", async () => {
    server = await createTestServer({ mcpToken: MCP_TOKEN });

    const response = await initialize({
      authorization: `Bearer ${MCP_TOKEN}`,
      origin: "https://attacker.example",
    });

    expect(response.statusCode).toBe(403);
  });
});

describe("stdio MCP server", () => {
  const directories: Array<string> = [];

  afterEach(() => {
    for (const directory of directories.splice(0)) {
      rmSync(directory, { force: true, recursive: true });
    }
  });

  test("answers over stdout, logs to stderr, and exits when stdin closes", async () => {
    const directory = mkdtempSync(join(tmpdir(), "hem-mcp-stdio-test-"));
    directories.push(directory);
    const dbPath = join(directory, "hem.sqlite");
    // The stdio server opens the database read-only, so create and migrate it first.
    await Effect.runPromise(
      Layer.build(makeDatabaseLayer({ filename: dbPath })).pipe(Effect.scoped),
    );

    const child = spawn(process.execPath, [join(import.meta.dirname, "../mcp-stdio.ts")], {
      env: { ...process.env, HERMES_HEALTH_DB_PATH: dbPath },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    const exited = new Promise<number | null>((resolve) => {
      child.on("exit", resolve);
    });

    child.stdin.end(
      [
        INITIALIZE,
        JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
        JSON.stringify({
          id: 2,
          jsonrpc: "2.0",
          method: "tools/call",
          params: { arguments: {}, name: "get_data_catalog" },
        }),
        "",
      ].join("\n"),
    );

    expect(await exited).toBe(0);
    const messages = stdout
      .trim()
      .split("\n")
      .map((line) => Schema.decodeUnknownSync(JsonRpcResponse)(line));
    expect(messages).toMatchObject([
      { id: 1, result: { serverInfo: { name: "hem" } } },
      { id: 2, result: { isError: false } },
    ]);
    expect(stderr).toContain('"event":"mcp_request"');
  }, 15_000);
});
