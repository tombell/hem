# MCP server

Hem Web includes a read-only [Model Context Protocol](https://modelcontextprotocol.io) server, so agents can query your health data. It does not expose imports, raw export payloads, or any way to change data.

There are two transports:

| Transport       | Use when                                                   | Auth                      | Database  |
| --------------- | ---------------------------------------------------------- | ------------------------- | --------- |
| stdio           | The agent runs on the same machine as the database.        | None (local process)      | Read-only |
| Streamable HTTP | The agent connects to a running server, possibly remotely. | `HERMES_HEALTH_MCP_TOKEN` | Shared    |

## What agents get

Tools, all annotated read-only and idempotent:

| Tool                        | Returns                                                                     |
| --------------------------- | --------------------------------------------------------------------------- |
| `get_data_catalog`          | Sources (`sourceKey`), coverage, time zones, and the data types each has.   |
| `list_imports`              | Export batches, newest first, for checking freshness.                       |
| `get_daily_metrics_summary` | Per-metric days recorded, missing days, min, max, average, sum, and latest. |
| `get_workout_summary`       | Per-activity counts and duration, distance, and energy totals.              |
| `get_sleep_summary`         | Per-night stage minutes, window, and an overlap flag.                       |
| `get_samples_summary`       | Per-type statistics, optionally rolled up by day.                           |
| `get_daily_metrics`         | Daily metric records.                                                       |
| `get_workouts`              | Workout records.                                                            |
| `get_sleep`                 | Sleep stage intervals.                                                      |
| `get_samples`               | Quantity samples.                                                           |
| `get_category_samples`      | Category samples.                                                           |

Record tools return 100 records by default and at most 500 per call. Pass `nextCursor` back as `cursor` while `hasMore` is true.

The server also offers:

- The `hem://catalog` resource, the same JSON as `get_data_catalog`.
- The `weekly_health_review` and `sleep_review` prompts.

The server's instructions tell agents to call `get_data_catalog` first and to filter to one `sourceKey` per metric so the iPhone and Apple Watch don't double count. They also say that missing days are gaps rather than zeros, that values in different units are never added, and that sleep intervals can overlap.

Invalid arguments, such as an unordered date range, come back as tool errors with a message the agent can act on. Database errors come back as a generic internal error.

## stdio

```sh
pnpm mcp:stdio
```

The stdio server opens `HERMES_HEALTH_DB_PATH` read-only. It reads `.env` files upward from the `web` package, not from the client's working directory. It needs no token. The database must already exist at the current schema version, so run the HTTP server (or `pnpm seed:sample`) once first. Protocol messages go to stdout and logs go to stderr.

MCP clients start the server themselves, so give them an absolute path. Use the Node version pinned in the root `mise.toml`; `mise which node` prints its path.

**Claude Code**

```sh
claude mcp add hem -- node /path/to/hem/web/src/server/mcp-stdio.ts
```

**Codex** (`~/.codex/config.toml`)

```toml
[mcp_servers.hem]
command = "node"
args = ["/path/to/hem/web/src/server/mcp-stdio.ts"]
```

**Cursor** (`~/.cursor/mcp.json` or `.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "hem": {
      "command": "node",
      "args": ["/path/to/hem/web/src/server/mcp-stdio.ts"]
    }
  }
}
```

**T3 Code** uses the configuration of the agent it runs (Claude Code or Codex), so add the server there. To use a custom database, set `HERMES_HEALTH_DB_PATH` in the client's environment for the server, or in `web/.env`.

## Streamable HTTP

The HTTP server mounts `/mcp` only when `HERMES_HEALTH_MCP_TOKEN` is set. Without it, `/mcp` returns 404. Generate a long random token that differs from `HERMES_HEALTH_BEARER_TOKEN`:

```dotenv
HERMES_HEALTH_MCP_TOKEN=replace-with-a-different-long-random-secret
```

`/mcp` accepts only this token. The import bearer token returns 401, so an agent never holds a credential that can write data. Responses use `Cache-Control: no-store`. Requests that send an `Origin` header are rejected with 403, which blocks browser pages from reaching the endpoint. Agents and other non-browser clients don't send one. The endpoint shares the per-IP rate limit with the rest of the server.

The endpoint supports MCP protocol versions `2026-07-28` (sessionless) and `2025-11-25`, `2025-06-18`, and `2025-03-26` (sessions, ended with `DELETE /mcp`).

**Claude Code**

```sh
claude mcp add --transport http hem https://hem.example.test/mcp \
  --header "Authorization: Bearer $HEM_MCP_TOKEN"
```

**Codex** (`~/.codex/config.toml`)

```toml
[mcp_servers.hem]
url = "https://hem.example.test/mcp"
bearer_token_env_var = "HEM_MCP_TOKEN"
```

**Cursor**

```json
{
  "mcpServers": {
    "hem": {
      "url": "https://hem.example.test/mcp",
      "headers": { "Authorization": "Bearer ${env:HEM_MCP_TOKEN}" }
    }
  }
}
```

## Logging

Each tool call, resource read, and prompt request logs one line, `{"event":"mcp_request","method":…,"target":…,"outcome":…,"durationMs":…}`. Arguments and results are never logged.

## Privacy

Agents send what they read to their model provider. Health data is sensitive, so connect only agents and providers you trust with it.
