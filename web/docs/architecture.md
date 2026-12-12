# Architecture

## Repository layout

The repository is a single pnpm package:

| Path           | Contents                                                     |
| -------------- | ------------------------------------------------------------ |
| `src/server`   | Fastify API, SQLite storage, and server tests.               |
| `src/web`      | Preact dashboard, built to `dist/` and served by the server. |
| `src/contract` | OpenAPI document and generated response types.               |
| `scripts`      | Local development scripts (such as `seed-sample.ts`).        |

The root holds the tooling and its config: TypeScript (`tsconfig.json`, `src/web/tsconfig.json`,
`tsconfig.base.json`), Vite (`vite.config.ts`), Oxlint (`oxlint.config.ts`), Oxfmt
(`oxfmt.config.ts`), and Vitest (`vitest.config.ts`). Run everything from the root:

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
The Docker image installs only production dependencies (`dependencies` in `package.json`);
frontend dependencies bundled by Vite live in `devDependencies`. CI runs the checks on
pushes to `main`.

## Local development

Run `pnpm dev` to start the server (restarting on changes) and the Vite dev server together. To preview with fictional data instead of your own, run `pnpm seed:sample` to rebuild `data/sample.sqlite` (120 days from a sample iPhone and Apple Watch; vary it with `--days 30` or `--seed 2`), then run `pnpm start:sample` in place of `pnpm start`. Your configured database is not touched. Open the dashboard URL printed by Vite. Its development proxy targets `http://127.0.0.1:3000`; change `vite.config.ts` if using another API port. Production assets are served by Fastify, and the container build includes them.

## API contract

`src/contract/openapi.json` is the source of truth for the HTTP API. The server serves it at `/openapi.json` and its contract tests check responses against it. The dashboard imports response types from `src/contract/index.ts`, generated from the same document.

Run `pnpm api:types` after changing `src/contract/openapi.json`, then `pnpm format`. Generated response types are committed. The generator runs in an isolated, pinned TypeScript 5 tool environment because it uses compiler APIs not exposed by TypeScript 7; application checks continue to use the project's TypeScript 7 compiler.
