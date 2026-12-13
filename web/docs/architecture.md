# Architecture

## Repository layout

The repository is a single pnpm package:

| Path         | Contents                                      |
| ------------ | --------------------------------------------- |
| `src/server` | HTTP API, MCP server, SQLite storage, tests.  |
| `scripts`    | Local development scripts (`seed-sample.ts`). |

The root holds the tooling and its config: TypeScript (`tsconfig.json`, `tsconfig.base.json`),
Oxlint (`oxlint.config.ts`), Oxfmt (`oxfmt.config.ts`), and Vitest (`vitest.config.ts`). Run
everything from the root:

```sh
pnpm check       # format, lint, typecheck, test
pnpm format      # format files (--check to verify only)
pnpm lint
pnpm typecheck
pnpm test        # vitest run; `pnpm exec vitest` to watch
pnpm audit --prod
```

The backend runs TypeScript directly in Node, so there is no server build step.
The Docker image installs only production dependencies (`dependencies` in `package.json`).
CI runs the checks on pushes to `main`.

## Server structure

The server is built with [Effect](https://effect.website). `src/server/server.ts` composes these layers:

| Module                    | Role                                                                   |
| ------------------------- | ---------------------------------------------------------------------- |
| `app-config.ts`           | `AppConfig` service, read from the environment and `.env` files.       |
| `sqlite.ts`               | SQLite client layer and schema migrations.                             |
| `schema.ts`               | `effect/Schema` models for payloads, responses, and summaries.         |
| `store.ts` (`store-*.ts`) | `HealthStore` service: imports, record queries, and analytics.         |
| `http/api.ts`             | `HttpApi` definition the OpenAPI document is generated from.           |
| `http/routes.ts`          | HTTP routes, bearer auth, and the JSON error envelope.                 |
| `http/middleware.ts`      | Per-client rate limiting and security headers for every route.         |
| `http/logger.ts`          | Metadata-only JSON request logging (no bodies, query values, or data). |
| `mcp/toolkit.ts`          | Read-only MCP tools backed by `HealthStore`.                           |
| `mcp/server.ts`           | MCP instructions, resource, prompts, logging, and the `/mcp` endpoint. |
| `mcp-stdio.ts`            | Entry point for the stdio MCP server (`pnpm mcp:stdio`).               |

## Local development

Run `pnpm dev` to start the server with reload on changes. To preview with fictional data instead of your own, run `pnpm seed:sample` to rebuild `data/sample.sqlite` (120 days from a sample iPhone and Apple Watch; vary it with `--days 30` or `--seed 2`), then run `pnpm start:sample` in place of `pnpm start`. Your configured database is not touched.

## API contract

`src/server/http/api.ts` defines the HTTP API as an Effect `HttpApi`, built from the schemas in `src/server/schema.ts`. The server generates its OpenAPI document from that definition with `OpenApi.fromApi` and serves it at `/openapi.json`. The router in `routes.ts` still handles requests itself, so `openapi-contract.test.ts` sends real requests and decodes each response with the schema the API declares for that endpoint and status.
