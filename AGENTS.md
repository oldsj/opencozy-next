# AGENTS.md

A React web app and native apps, on a server in Rust for Cloudflare (`cloud/`, being built).
**The Go server is frozen:** it never ran for anyone, nobody adds to it, and it stays as the reference
for behavior until the switch. It keeps its own copy of the contract, so it doesn't follow `api/`.
`CLAUDE.md` only imports this file; edit this one.

Read the rules for every app first: @.template/agents.md. They come from a shared template. Where they differ from this
file, this file wins:

- **Children's data:** what is kept, for how long and what is encrypted is in `docs/cloudflare-plan.md`, "Children's data".
- **Verify:** there is no verify skill. Use the change with `make dev` (`cloud/README.md`), as `.template/verify.md` says.

## Layout

```text
name.xcconfig           The name people see, once for everything ("The name", below)
api/src/*.yaml          The wire contract, one file per domain; bundled into api/openapi.yaml, from
                        which the TS client and the Rust types are generated.
web/                    React + Vite app; web/src/api/schema.gen.ts is generated
web/src/offline/        The wall and a child's page without internet: the saved day, held ticks, /sw.js;
                        and the wall's live updates (/api/live)
web/src/house/          Local Home cards, loaded only after the house answers. Which thing a card's ID stands for, only the
                        house says (house-agent/README.md). The made-up house lives in web/demo.
web/design/             OpenCozy's design system (@app/design): tokens, components, previews (its README; why: DESIGN.md)
ios/                    iOS app (XcodeGen, Swift): its own README; CI in .github/workflows/ios.yml
.template/              Shared by every app made from the template. Never edit it here: its README
android/                The wall display's WebView shell (Gradle, Java): its own README; CI in .github/workflows/android.yml
cloud/                  The server, in Rust for Cloudflare: its own README, which says how to add an area.
                        `make cloud`; CI in .github/workflows/cloud.yml
house-agent/            A small program for the house, a Rust workspace of its own: it serves the pages to the screens there
                        and stands between them and the lights, locks and cameras. Made-up data only so far. Its README;
                        `make house-agent`; CI in .github/workflows/house-agent.yml
house-agent/calendars/  A program of its own, which reads iCloud calendars at home and sends their titles and times here. Its README

The Go server, frozen:
cmd/app/                main: `app serve` (default), `migrate`, `bootstrap-owner`, `add-adult`, `rekey`, `import`
internal/config/        The only package that reads the environment (lint-enforced)
internal/db/            Pool, goose migrations (migrations/*.sql), sqlc queries (queries/*.sql)
internal/db/dbq/        sqlc output. Generated: never edit.
internal/api/           Go's frozen contract (openapi.yaml) and the oapi-codegen output (strict server interface + models). Generated: never edit.
internal/server/        Handlers (implement api.StrictServerInterface), routing, sessions
internal/httpx/         Middleware: security headers, client IP, rate limit, body limit, logs, recover
internal/auth/          Passwords (argon2id; old scrypt hashes rehashed on sign-in), tokens
internal/actor/         Who is calling: resolves cookies and bearer tokens to an Actor
internal/authz/         The authorization table, read from the spec's x-actors declarations
internal/command/       State changes: transaction, household lock, time after locks, idempotency
internal/ledger/        Points: award once per source, reverse, redeem, refund; never below zero
internal/clock/         The time: the database clock, or a Fake in tests
internal/day/           The household day: dates, times of day, windows, DST rules
internal/occurrence/    Occurrence IDs: a UUIDv5 of definition and household day (server and importer)
internal/testdb/        A fresh migrated Postgres database per integration test
web/*.go                Go package that embeds web/dist (build tag embedweb) and serves it
charts/<app>/           Helm chart, published to oci://ghcr.io/oldsj/charts
tools/go.mod            Pinned Go tools (oapi-codegen, sqlc, golangci-lint, govulncheck, air)
```

## Rules

- **This repository is public.** Never commit secrets, real household data, real names,
  internal hostnames or addresses, or screenshots of a real installation. Fixtures and examples
  use fictional data and `example.test`. CI runs on GitHub-hosted runners only; never add
  self-hosted runners.
- **Private words are checked before every push** by a git hook (`make hooks`), from a list outside the
  repository: `~/.config/opencozy-next/private-words.txt`. Pass a pull request's or issue's text through
  `node web/scripts/private-check.mjs text <file>` before you post it. Never skip the hook, and never
  print or commit the list.

- **The server's own rules** are in `cloud/README.md`. Read it before you change anything in `cloud/`.
- **The house agent** (`house-agent/README.md`) listens on 127.0.0.1 only, because screens can't sign in to it yet. The only
  word that it passes on to a device is `locked`: never one that unlocks a door, opens a garage door or sets an alarm. Don't
  weaken that, and never put a real key, camera, device or room into the repository.
- **Contract first.** Change `api/src/*.yaml`, then `make gen`. Never edit `api/openapi.yaml`,
  `web/src/api/schema.gen.ts` or `cloud/crates/api/src/generated/`.
- **Go only** (frozen; for a fix that can't wait): never edit `*.gen.go` or `internal/db/dbq/`, and the
  next three rules hold.
- **SQL only in `internal/db/queries/*.sql`**, through sqlc. Never build SQL from strings. Every
  query on household data takes the actor's household id (`WHERE household_id = $1 AND ...`).
- **Points only through `internal/ledger`**, under the child's lock; `point_ledger` is
  append-only. (One exception: `internal/importer` writes old rows with their IDs and times into
  an empty database, with every ledger trigger on.) **Household days and hours only through `internal/day`.**
- **Schema changes are new goose migrations** (`internal/db/migrations/NNNNN_name.sql`); never edit
  one that has been merged.
- **The web app calls the API only through `web/src/api/client.ts`** (`$api` hooks, or `client`).
  ESLint forbids `fetch` and `dangerouslySetInnerHTML`. The house agent isn't that API: only
  `web/src/house/stream.ts` and its client talk to it.
- **Errors** are `{"error": {"code", "message"}}`: `code` is stable snake_case, `message` is safe
  to show.
- **Sign-in** is `/signin`, outside the app and `/api` ("Signing in" in `api/src/openapi.yaml`). The web
  app goes there only through `web/src/signin.ts`, which keeps `next` a path of this app.
- **UI comes from the design system.** Build screens from `@app/design` components and token
  utilities (`bg-surface`, `text-muted-foreground`, `text-section`); never a hex colour, a Tailwind
  palette class (`stone-500`), `dark:` or an opacity modifier (`make design` fails on them).
  Something new goes into `web/design` first, with a preview: `web/design/README.md`. Product and
  design rules: `PRODUCT.md`, `DESIGN.md`.
- **No inline `<script>`, `<style>` or `style=` in the web app.** The CSP forbids them.
  Use Tailwind classes.
- **Go config** is env only, read in `internal/config`. Secrets have no defaults. Add new variables
  to `.env.example` and to the chart.
- Don't weaken security headers, CSP, cookie flags, rate limits or tests to make something pass.

## The name

The name people see is one line, `name.xcconfig`. A text takes it from there and never spells it out (`make lint` checks):

| Where | How |
| --- | --- |
| `web/src`, `web/demo` | `APP_NAME` from `web/src/app-name.ts`; `%APP_NAME%` in HTML. Components in `web/design` get it as a prop |
| `cloud/crates/worker` | `crate::APP_NAME`; `env!("APP_NAME")` inside `concat!`. In tests: `cloud/local/name.mjs` |
| `ios` | `AppName.text`; `$(APP_NAME)` in `project.yml` |
| `android` | Texts with the name are in `app/build.gradle` |

What follows looks like the name but isn't it. Paired devices, saved data or the other side know it by its exact text, so
**it never changes with the name**: the `X-OpenCozy-*` headers, user agents, `opencozy://signin`, `opencozy-pair:v1` and
the `OPENCOZY-*-V1` texts that get signed, the Keychain service and every other `org.opencozy.*` name in the apps,
`opencozy-approvals`, `opencozy` in a push and between the web view and its page, `opencozy:*` in the browser's storage,
cookies, the Worker and its buckets, the `OPENCOZY_*` settings and `OpenCozyAppGroup`, and the contract in `api/`. Types,
targets and files keep theirs too.

## Add an endpoint

Example: let adults rename the household.

1. **Contract.** In the domain file `api/src/household.yaml` add the operation
   (`operationId: renameHousehold`) with limits on every field (`maxLength`, `minimum`,
   `additionalProperties: false`), a request `example`, and `$ref`s to `common.yaml`'s error
   responses. Declare who may call it: `x-actors: [adult]` (or `[public]`), plus `x-scopes` when
   service or assistant credentials are allowed, `x-display-scopes` for displays, `x-child-param`
   for a child in the path, `x-recent-auth: true` for sensitive changes, `x-body-limit` in bytes
   and `x-command: true` for any state change, with the required
   `$ref: common.yaml#/parameters/IdempotencyKey` header (add `x-record-response: false` when the
   response holds a secret). A new path also gets one line in `api/src/openapi.yaml`.
2. **Generate.** `make gen`.
3. **Server.** A handler in its area: `cloud/README.md`.
4. **UI.** Call `$api.useMutation('post', '/household/name', { onSuccess: invalidate })`. Add a
   Vitest test for non-trivial UI logic. Answer it in the click-through too (`web/demo/family.ts`).
5. **Check.** `make lint test`. Before a PR, `make ci`.

## Commands

```bash
make setup     # pnpm install + the browser for `make design`
make gen       # bundle api/src, regenerate the TS client and the Rust types (needs rustup)
make fmt       # eslint --fix
make lint      # tsc, eslint, redocly
make design    # design system: build previews, check tokens, @dsCard markers, axe
make test      # vitest
make dev       # the app and the server with two made-up families, on http://localhost:5173/signin (cloud/README.md)
make demo      # the click-through (web/demo): a made-up family and house, no server
make security  # pnpm audit, osv-scanner on the web, Rust and camera lockfiles
make cloud     # the server: generated code, format, clippy, tests, the Worker built and asked (needs worker-build)
make house-agent # the program for the house: format, clippy, tests on 127.0.0.1:7221-7224
make ci        # what CI runs for the web app, design system and contract

make dev-go    # the frozen Go server: Postgres + API with hot reload (:8080) + Vite; the web app can't sign in to it
make ci-go     # what CI runs when Go's files change: gen-check-go lint-go test-go security-go
               # import-journey check-e2e-build chart image
```

CI's first job, `What changed`, decides which jobs run; the others show as skipped. Go's image and chart
are published only when Go's files change. `web/e2e` doesn't run: the specs drove the Go server and wait
to be ported.

Go integration tests need `TEST_DATABASE_URL`; `make test-go` sets it to the Compose Postgres. Without
it they skip locally and fail in CI.

## Releases

Merge whatever is ready. **Ask for a release only when a batch of work is finished:** the last merge of the batch adds one plain
line about it to `.github/batch.md`, the newest on top. The first batch makes the file.

- That merge checks and builds all of `main` as it is then, and sends it to the owner's release Worker
  (`.github/workflows/release.yml`). It makes a version which isn't live, and only the owner's yes to exactly that one puts it live.
- At most one release waits for the owner at a time. So while one waits, don't touch `batch.md`.
- The owner makes the first release by hand. Don't make `batch.md` before that.
- A new secret, setting, bucket or kind of storage can't come this way: the owner adds it at Cloudflare first.
- `.github/send.mjs` is a copy from the release Worker's own repository. Change it there first.

## Deploying the Go server

Every setting a deployment needs (env, chart values, router, Home Assistant, Google, Apple,
apps) is in `docs/deploy.md`; keep it current when you add one. The chart in `charts/<app>/` is the deploy artifact. Any change under it needs a `version` bump
in `Chart.yaml` (`make chart` checks). A release sets `appVersion` to the image tag (the commit
SHA) and `image.digest` in the deployment's values file, which lives outside this repository.
Don't deploy from this repository.
