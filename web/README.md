# Hem Web

Hem Web is the HTTP API and SQLite data store for health data exported by the [Hem](https://github.com/tombell/hem-app) iOS app.

Implementation detail (workspace layout, tooling, database, dashboard internals) lives in [docs/](./docs/).

## Requirements

- Node.js LTS (managed by [mise](https://mise.jdx.dev/) via `.mise.toml`)
- pnpm
- SQLite CLI for backup and restore operations

## Setup

```sh
mise install
pnpm install
cp .env.example .env # or create .env manually
```

At minimum, configure a high-entropy bearer token:

```dotenv
HERMES_HEALTH_BEARER_TOKEN=replace-with-a-long-random-secret
```

`.env` is ignored by Git. Environment variables already present in the process take precedence over `.env` files.

### Configuration

| Variable                             | Default                       | Description                                                                        |
| ------------------------------------ | ----------------------------- | ---------------------------------------------------------------------------------- |
| `HERMES_HEALTH_BEARER_TOKEN`         | required                      | Bearer token for Apple Health endpoints.                                           |
| `HERMES_HEALTH_DASHBOARD_TOKEN`      | unset                         | Optional read-only token for dashboard queries. Must differ from the import token. |
| `HERMES_HEALTH_DB_PATH`              | `apps/server/data/hem.sqlite` | SQLite database path.                                                              |
| `HERMES_HEALTH_MAX_BODY_BYTES`       | `5242880`                     | Maximum JSON import body size.                                                     |
| `HERMES_HEALTH_PUBLIC_URL`           | `/`                           | HTTP(S) or absolute-path OpenAPI server URL.                                       |
| `HERMES_HEALTH_RATE_LIMIT_MAX`       | `300`                         | Requests allowed per client IP and window.                                         |
| `HERMES_HEALTH_RATE_LIMIT_WINDOW_MS` | `60000`                       | In-memory rate-limit window in milliseconds.                                       |
| `HOST`                               | `127.0.0.1`                   | Listen address.                                                                    |
| `PORT`                               | `3000`                        | Listen port.                                                                       |

## Running

```sh
pnpm start
```

The database directory is created automatically. Numbered, transactional migrations run at startup. A database created by a newer unsupported application version is rejected rather than modified.

Operational endpoints do not require authentication:

- `GET /health` — process liveness
- `GET /ready` — process and SQLite readiness
- `GET /openapi.json` — OpenAPI 3.1 document

## Dashboard

The dashboard is a read-only view of imported data. Set `HERMES_HEALTH_DASHBOARD_TOKEN` to a separate high-entropy secret in `.env`, then build and start:

```sh
pnpm build
pnpm start
```

Open `http://127.0.0.1:3000/dashboard/` and enter the dashboard token. The token stays in tab memory and clears on reload or disconnect. It can read Apple Health query endpoints but cannot import data. The existing import token continues to work for the iOS app. Without a dashboard token configured, the existing API behavior is unchanged.

When a reverse proxy strips a prefix such as `/hem`, open `/hem/dashboard/`. Dashboard assets and API requests resolve relative to that path, so the same image works directly and behind the proxy.

The dashboard shows daily metric charts and values, workouts, individual sleep intervals, and import history. Filters are stored in the URL; health records and credentials are never persisted to browser storage. Select one export source at a time to avoid combining duplicate data across devices. Date ranges are limited to 366 days. Queries follow pagination and fail visibly rather than presenting incomplete totals.

## API

All `/apple-health/*` endpoints require `Authorization: Bearer <token>`. Import an export with:

```sh
curl --fail-with-body \
  -H "Authorization: Bearer $HERMES_HEALTH_BEARER_TOKEN" \
  -H 'Content-Type: application/json' \
  --data-binary @apple-health-export.json \
  http://127.0.0.1:3000/apple-health/import
```

The response identifies whether the range was created, duplicated, or replaced and includes normalized fact counts. Health record intervals allow `end` to equal `start`, preserving zero-duration HealthKit samples.

Query endpoints cover sources, imports, daily metrics, samples, category samples, workouts, and sleep. Collection responses include `hasMore` and an opaque `nextCursor`. Pass that value back as `cursor` while retaining the same filters:

```sh
curl --get \
  -H "Authorization: Bearer $HERMES_HEALTH_BEARER_TOKEN" \
  --data-urlencode 'limit=100' \
  --data-urlencode "cursor=$NEXT_CURSOR" \
  http://127.0.0.1:3000/apple-health/samples
```

See `/openapi.json` for complete payloads, filters, responses, and status codes.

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

Requires an Apple silicon Mac. Start the container system service once, then build and run:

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

Hem Web stores sensitive health information. Keep the default loopback bind address and expose it only through a TLS-terminating reverse proxy or private network. Generate a high-entropy bearer token, keep it outside source control, and rotate it if it may have been disclosed.

Restrict the database directory and backup files to the service account (directory mode `0700`, file mode `0600`) and encrypt off-host backups. Health responses use `Cache-Control: no-store`.

The process applies a per-IP in-memory rate limit. Multi-process deployments must enforce a shared limit at the reverse proxy or replace the in-memory store. Do not trust forwarded client-IP headers unless the proxy is trusted and configured accordingly.

Application logs are structured JSON and omit request bodies and query parameters.

## Development

```sh
pnpm install
pnpm dev     # server and dashboard with reload
pnpm check   # format, lint, typecheck, test, build
```

See [docs/architecture.md](./docs/architecture.md) for the workspace layout and commands.
