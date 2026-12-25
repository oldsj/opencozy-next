# opencozy-next

A rewrite of OpenCozy, a family dashboard, in React and Rust on Cloudflare. It runs locally, and doesn't
replace the current app yet. The plan is [docs/cloudflare-plan.md](docs/cloudflare-plan.md).

## Try it

```bash
make dev
```

This starts the web app and the Rust server with two made-up families. Open http://localhost:5173/signin
(not in Safari) and choose who you are: a parent, the wall or a child. It needs Node 24 and
[rustup](https://rustup.rs), and fetches the rest itself, which takes a few minutes the first time. Stop it
with Ctrl-C. More about the server: [cloud/README.md](cloud/README.md).

**The Go server is frozen, and everything below describes it.** It never ran for anyone and stays as the
reference for behavior until the Rust server in `cloud/` replaces it. The web app no longer signs in to it.

## Stack

| | |
|-|-|
| API | Go 1.27, `net/http` ServeMux, `log/slog`, OpenAPI 3.1 contract with [oapi-codegen](https://github.com/oapi-codegen/oapi-codegen) strict server and request validation |
| Data | PostgreSQL 18, pgx v5, [sqlc](https://sqlc.dev), [goose](https://github.com/pressly/goose) migrations (embedded, run at start under an advisory lock) |
| Web | React 19, TypeScript 6 (strict), Vite 8, TanStack Query and Router, Tailwind 4, [openapi-fetch](https://openapi-ts.dev) client generated from the same contract, pnpm |
| Tests | Go unit + integration tests against real Postgres (`-race`), Vitest |
| Ship | One static binary embedding the SPA; distroless image for amd64 and arm64; Helm chart on `oci://ghcr.io/oldsj/charts` |
| Updates | Renovate, plus `renovate.json` |

```text
browser ──HTTPS──> gateway (Envoy) ──> app pod         (one Go binary, :8080)
                                                 ├── /healthz /readyz
                                                 ├── /api/*  security headers → CSRF check → body limit
                                                 │           → rate limit (auth) → session → OpenAPI validation
                                                 │           → strict handlers → sqlc → pgx ──TLS──> CNPG Postgres
                                                 └── /*      embedded SPA (hashed assets immutable, index no-cache)
```

Security defaults are in [SECURITY.md](SECURITY.md). How to work in the code, including adding an
endpoint end to end, is in [AGENTS.md](AGENTS.md).

## Develop

The web app and the Go server need Go, Node 26 with pnpm, Docker, and for `make chart` Helm and kubeconform.

```bash
make setup   # once
make demo    # the web app with a made-up family and no server, in web/demo/dist
make ci      # what CI runs for the web app, design system and contract
make dev-go  # Postgres in Docker, Go API with hot reload on :8080, Vite on http://localhost:5173
make ci-go   # what CI runs when the Go server's files change
```

`make dev-go` copies `.env.example` to `.env` (local database). Create the first adult with
`go run ./cmd/app bootstrap-owner -household … -time-zone … -email … -name …` (password on stdin).

## Deploy

The Helm chart in `charts/opencozy-next/` is the deploy artifact, published as
`oci://ghcr.io/oldsj/charts/opencozy-next`. It holds the Deployment, Service, NetworkPolicy, a
CloudNativePG Cluster, and optionally a OnePasswordItem and the route (Certificate, ListenerSet
and HTTPRoute on a Gateway API gateway). `charts/opencozy-next/ci/example.yaml` shows a
deployment's values file; every value in it is a placeholder. Installation-specific values and
secrets live with the deployment, never in this repository.

After a deploy, `scripts/smoke.sh https://cozy.example.test` checks the installation without
changing anything: health, that the new server answers, the sign-in and error contract (including that the passkey domain fits the site, so imported passkeys sign in), the iOS
apps' passkey file, MCP `tools/list` and the router's gates (tokens from the environment; see the
script). It then prints a checklist for what only a person can check.

## Assistants (MCP)

An adult issues an assistant key in Manage → Connections and picks what it may do. The
assistant acts as that adult, for every child, and what it does is recorded as the adult "via"
the assistant. Its tools are the API's own operations (`internal/server/mcp_tools.go`), so they
follow the same rules; `tools/list` shows only what the key's scopes allow. A tool that changes
something takes a `requestId` (a new UUID per action; repeat it only to retry).

Over HTTP (stateless, JSON answers), with placeholder values:

```json
{ "mcpServers": { "opencozy": { "type": "http", "url": "https://cozy.example.test/api/mcp",
  "headers": { "Authorization": "Bearer <assistant key>" } } } }
```

Over stdio, the same tools: `OPENCOZY_MCP_TOKEN=<assistant key> app mcp` (with the usual
`DATABASE_URL`; logs go to standard error).

## Choices

Deliberate choices, inherited from the template this repository started from:

- **Go module at the repository root**, not `server/`, so `go:embed` can reach `web/dist` and
  the build is one binary. The SPA is embedded only with `-tags embedweb`; plain `go build` and
  `go test` work without a web build.
- **Tools in `tools/go.mod`** (`go tool -modfile=tools/go.mod ...`), so sqlc's and
  golangci-lint's dependencies stay out of the app's module graph and govulncheck's view, and
  Renovate still updates them.
- **No CORS, no Host/Origin guard of its own**: the SPA and API share an origin, and Go's
  `CrossOriginProtection` covers CSRF.
- **Postgres from Docker Compose locally and a service container in CI**, with the same image
  and credentials (`compose.yaml`); both run the same `make` targets against it.
- **Helm chart** rather than devspace/kustomize: a deployment consumes a versioned artifact.
- **pnpm `minimumReleaseAge`** (7 days) so a hand-added dependency gets the same cooldown as
  Renovate's.
- **TypeScript 6**, not 7: typescript-eslint and openapi-typescript don't support 7 yet.
- Postgres 18 for `uuidv7()` keys.

Not included, to stay lean: OpenTelemetry tracing and Prometheus metrics, email (verification,
password reset), MFA/passkeys, background jobs, i18n, a component library, devspace/kind,
preview environments, a dependency dashboard.

## License

OpenCozy is source-available under the [Business Source License 1.1](LICENSE). You may use,
modify and self-host it, including for your own household, school or organization. You may not
offer it to others as a hosted or managed service. Each version converts to the Apache License
2.0 four years after it is published.
