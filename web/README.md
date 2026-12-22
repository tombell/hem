<p align="center">
    <img src="../docs/hem.png" alt="Hem" width="600">
</p>

# Hem Web

Hem Web is the HTTP API, MCP server, and SQLite data store for health data exported by the [Hem](../app/README.md) iOS app.

See [docs/](./docs/) for workspace layout, tooling, and database details.

## Requirements

- Node.js and pnpm, managed by [mise](https://mise.jdx.dev/) via the root `mise.toml`
- SQLite CLI for backup and restore

## Setup

```sh
mise install
pnpm install
cp .env.example .env
```

Set a long random bearer token in `.env`:

```dotenv
HERMES_HEALTH_BEARER_TOKEN=replace-with-a-long-random-secret
```

Git ignores `.env`. Process environment variables override `.env`.

### Configuration

| Variable                             | Default           | Description                                               |
| ------------------------------------ | ----------------- | --------------------------------------------------------- |
| `HERMES_HEALTH_BEARER_TOKEN`         | required          | Bearer token for Apple Health import and query endpoints. |
| `HERMES_HEALTH_DB_PATH`              | `data/hem.sqlite` | SQLite database path.                                     |
| `HERMES_HEALTH_MAX_BODY_BYTES`       | `5242880`         | Maximum JSON import body size in bytes.                   |
| `HERMES_HEALTH_MCP_TOKEN`            | unset             | Bearer token for `/mcp`. Leave unset to disable it.       |
| `HERMES_HEALTH_PUBLIC_URL`           | `/`               | HTTP, HTTPS, or absolute-path OpenAPI server URL.         |
| `HERMES_HEALTH_RATE_LIMIT_MAX`       | `300`             | Requests allowed per client IP and window.                |
| `HERMES_HEALTH_RATE_LIMIT_WINDOW_MS` | `60000`           | In-memory rate-limit window in milliseconds.              |
| `HOST`                               | `127.0.0.1`       | Listen address.                                           |
| `PORT`                               | `3000`            | Listen port.                                              |

## Running

```sh
pnpm start
```

The server creates the database directory if it does not exist. Startup runs numbered, transactional migrations. The server rejects a database from a newer schema version rather than modifying it.

Operational endpoints do not require authentication:

- `GET /health` returns process liveness.
- `GET /ready` checks process and SQLite readiness.
- `GET /openapi.json` serves the OpenAPI 3.1 document.

## API

All `/apple-health/*` endpoints require `Authorization: Bearer <token>`. Import an export with:

```sh
curl --fail-with-body \
  -H "Authorization: Bearer $HERMES_HEALTH_BEARER_TOKEN" \
  -H 'Content-Type: application/json' \
  --data-binary @apple-health-export.json \
  http://127.0.0.1:3000/apple-health/import
```

The response states whether the server created, duplicated, or replaced the range, along with the record counts in the payload.

Imports add and update records but never delete them. Importing a range again updates its daily totals and matching records, and keeps stored records that the new payload omits, including records since deleted from Apple Health. Only the latest raw payload is kept for each range. Records match by `id`. Records without an `id` match by type, timestamps, and unit or value.

Each record must start within the payload's `range`, and may end after it. Health record intervals allow `end` to equal `start` for zero-duration HealthKit samples.

Query endpoints cover sources, imports, daily metrics, samples, category samples, workouts, and sleep. Collection responses include `hasMore` and an opaque `nextCursor`. Pass `nextCursor` back as `cursor` with the same filters:

```sh
curl --get \
  -H "Authorization: Bearer $HERMES_HEALTH_BEARER_TOKEN" \
  --data-urlencode 'limit=100' \
  --data-urlencode "cursor=$NEXT_CURSOR" \
  http://127.0.0.1:3000/apple-health/samples
```

See `/openapi.json` for complete payloads, filters, responses, and status codes.

## MCP

Agents can query the data through a read-only MCP server, either locally over stdio (`pnpm mcp:stdio`) or at `/mcp` on the running server when `HERMES_HEALTH_MCP_TOKEN` is set. See [docs/mcp.md](./docs/mcp.md) for tools and client setup.

## Deployment

The `Dockerfile` builds a self-contained image that listens on `0.0.0.0:3000` and stores the database at `/data/hem.sqlite`. Run it with Docker or Apple's [`container`](https://github.com/apple/container) tool.

### Docker

```sh
docker build -t hem-web .
docker run -d --name hem-web \
  --env-file .env \
  -p 127.0.0.1:3000:3000 \
  -v hem-web-data:/data \
  hem-web
```

### Apple container

Apple container requires an Apple silicon Mac. Start the container system service once, then build and run:

```sh
container system start
container build -t hem-web .
container run -d --name hem-web \
  --env-file .env \
  -p 127.0.0.1:3000:3000 \
  -v hem-web-data:/data \
  hem-web
```

## Backup and restore

SQLite runs in WAL mode, so copy the database with SQLite's online backup rather than copying files. See [docs/database.md](./docs/database.md#backup-and-restore).

## Security

Keep the default `127.0.0.1` bind address and expose Hem Web only through a TLS-terminating reverse proxy or private network. Generate a long random bearer token, keep it out of Git, and rotate it if you suspect disclosure. Give agents the separate MCP token, which can only read.

Restrict the database directory to mode `0700` and backup files to mode `0600` for the service account. Encrypt off-host backups. Health responses use `Cache-Control: no-store`.

The process applies a per-IP in-memory rate limit. Multi-process deployments must enforce a shared limit at the reverse proxy or replace the in-memory store. Do not trust forwarded client-IP headers unless your reverse proxy strips and sets them.

Application logs write structured JSON and omit request bodies and query parameters.

## Development

```sh
pnpm install
pnpm dev     # server with reload
pnpm check   # format, lint, typecheck, test
```

See [docs/architecture.md](./docs/architecture.md) for the workspace layout and commands.
