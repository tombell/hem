<p align="center">
    <img src="docs/hem.png" alt="Hem" width="600">
</p>

# Hem

Hem exports Apple Health data from iOS to your own self-hosted HTTP API, SQLite store, and read-only dashboard.

## Repository layout

| Path   | Project | Description                                               |
| ------ | ------- | --------------------------------------------------------- |
| `app/` | Hem App | iOS app for exporting HealthKit data ([README](app/README.md)) |
| `web/` | Hem Web | Fastify API, SQLite store, and Preact dashboard ([README](web/README.md)) |

## Development

### Web

Tool versions (`node` and `pnpm`) are managed by [mise](https://mise.jdx.dev/) via `mise.toml` at the repository root.

```sh
mise install
cd web
pnpm install
pnpm dev     # server and dashboard with reload
pnpm check   # format, lint, typecheck, test, build
```

### App

```sh
cd app
make format
make lint
make test
make build
make beta    # upload a build to TestFlight (see app/README.md)
```

## License

MIT — see [LICENSE](LICENSE).
