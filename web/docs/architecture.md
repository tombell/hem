# Architecture

## Workspace layout

The repository is a pnpm workspace:

| Path                | Package         | Contents                                                     |
| ------------------- | --------------- | ------------------------------------------------------------ |
| `apps/server`       | `@hem/server`   | Fastify API, SQLite storage, tests, scripts.                 |
| `apps/web`          | `@hem/web`      | Preact dashboard, built to `dist/` and served by the server. |
| `packages/contract` | `@hem/contract` | OpenAPI document and generated response types.               |

The root holds the shared tooling and its config: TypeScript (`tsconfig.base.json`),
Oxlint (`oxlint.config.ts`), Oxfmt (`oxfmt.config.ts`), and Vitest (`vitest.config.ts`).
Packages have no check scripts of their own; run everything from the root:

```sh
pnpm check       # format, lint, typecheck, test, build
pnpm format      # format files (--check to verify only)
pnpm lint
pnpm typecheck
pnpm test        # vitest run; `pnpm exec vitest` to watch
pnpm build
pnpm audit --prod
```

The backend runs TypeScript directly in Node, so there is no server build step.
The Docker image installs only production dependencies. CI runs the checks on
pushes to `main`.

## Local development

Run `pnpm dev` to start the server (restarting on changes) and the Vite dev server together. To preview with fictional data instead of your own, run `pnpm seed:sample` to rebuild `apps/server/data/sample.sqlite` (120 days from a sample iPhone and Apple Watch; vary it with `--days 30` or `--seed 2`), then run `pnpm start:sample` in place of `pnpm start`. Your configured database is not touched. Open the dashboard URL printed by Vite. Its development proxy targets `http://127.0.0.1:3000`; change the package's Vite config if using another API port. Production assets are served by Fastify, and the container build includes them.

## API contract

`packages/contract/src/openapi.json` is the source of truth for the HTTP API. The server serves it at `/openapi.json` and its contract tests check responses against it. The dashboard imports response types from `@hem/contract`, generated from the same document.

Run `pnpm api:types` after changing `packages/contract/src/openapi.json`, then `pnpm format`. Generated response types are committed. The generator runs in an isolated, pinned TypeScript 5 tool environment because it uses compiler APIs not exposed by TypeScript 7; application checks continue to use the project's TypeScript 7 compiler.
