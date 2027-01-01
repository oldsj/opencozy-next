# Every CI step is a target here, so `make ci` and `make ci-go` run what GitHub Actions runs.
# The Go server is frozen: its targets end in -go (and import-*, image, chart), and CI runs them only
# when its files change. The app's new server is the Rust in cloud/.
# Needs: Go (any recent; go.mod's go line fetches the exact toolchain), Node 26 with pnpm,
# Docker (Compose and buildx; CI passes DB_UP= and needs none), Helm and kubeconform.

.DEFAULT_GOAL := help
SHELL := bash
.SHELLFLAGS := -euo pipefail -c

APP        ?= opencozy-next
IMAGE      ?= ghcr.io/oldsj/$(APP)
CHART      := charts/$(APP)
PLATFORMS  ?= linux/amd64,linux/arm64
GOTOOL     := go tool -modfile=tools/go.mod
PNPM       := pnpm --dir web

# Disposable Postgres from compose.yaml; tests make their own databases on it.
PG_PORT    ?= 54329
PG_ADMIN   := postgres://app:app-dev-only@localhost:$(PG_PORT)
export TEST_DATABASE_URL ?= $(PG_ADMIN)/app?sslmode=disable
# CI passes DB_UP= because its job already has a fresh Postgres (a service container, no Docker) at
# TEST_DATABASE_URL.
DB_UP ?= db-up

.PHONY: help
help: ## List targets
	@grep -E '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*## "}; {printf "  \033[36m%-14s\033[0m %s\n", $$1, $$2}'

## ---- Development -------------------------------------------------------------------------

.PHONY: setup
setup: hooks ## Install web dependencies and the browser `make design` uses
	$(PNPM) install --frozen-lockfile
	cd web && pnpm exec playwright install chromium

.PHONY: hooks
hooks: ## Check for private words before every push, on a machine that has the list (AGENTS.md)
	@if [ -f "$$HOME/.config/opencozy-next/private-words.txt" ]; then \
	  install -m 755 web/scripts/pre-push "$$(git rev-parse --git-path hooks)/pre-push"; \
	else echo 'No list of private words here: pushes are not checked for them.'; fi

.env:
	cp .env.example .env

.PHONY: dev
dev: WEB_PORT ?= 5173
dev: API_PORT ?= 8787
dev: cloud/node_modules web/node_modules ## The app with hot reload, the server and two made-up families: http://localhost:5173/signin (WEB_PORT, API_PORT; needs Node 24 and rustup)
	@# rustup's Rust first: Homebrew's can't build for WebAssembly.
	cd cloud && export PATH="$$(dirname "$$(rustup which cargo)"):$$HOME/.cargo/bin:$$PATH" && \
	{ command -v worker-build >/dev/null || cargo install worker-build@0.9.0 --locked; } && \
	WEB_PORT=$(WEB_PORT) API_PORT=$(API_PORT) npm run dev

cloud/node_modules: cloud/package-lock.json
	cd cloud && npm ci && touch node_modules

web/node_modules: web/pnpm-lock.yaml
	@# Without pnpm, corepack (part of Node 24) fetches the version that web/package.json names.
	cd web && export COREPACK_ENABLE_DOWNLOAD_PROMPT=0 && \
	$$(command -v pnpm || echo corepack pnpm) install --frozen-lockfile && touch node_modules

.PHONY: dev-go
dev-go: .env db-up ## The frozen Go server with hot reload: Go API on :8080 (air), Vite on http://localhost:5173
	@set -a; source .env; set +a; \
	trap 'kill 0' INT TERM EXIT; \
	$(GOTOOL) air & \
	$(PNPM) dev & \
	wait

.PHONY: db-up
db-up: ## Start Postgres (Docker Compose)
	POSTGRES_PORT=$(PG_PORT) docker compose up -d --wait postgres

.PHONY: db-down
db-down: ## Stop Postgres and delete its data
	docker compose down -v

.PHONY: gen
gen: gen-web ## Bundle api/src into api/openapi.yaml, then regenerate the TS client and the Rust types
	cd cloud && cargo xtask gen

.PHONY: gen-web
gen-web:
	$(PNPM) exec redocly bundle ../api/src/openapi.yaml -o ../api/openapi.yaml
	$(PNPM) gen

.PHONY: gen-check
gen-check: gen-web ## Fail if the bundled contract or the TS client is stale (`make cloud` checks the Rust)
	@git diff --exit-code -- api web/src/api || { echo 'Generated code is stale: run make gen and commit'; exit 1; }

.PHONY: gen-check-go
gen-check-go: ## Regenerate Go from its own frozen contract and SQL; fail if that or go.mod is stale
	go generate ./...
	go mod tidy
	cd tools && go mod tidy
	@git diff --exit-code -- . || { echo 'Generated Go code is stale: commit what make gen-check-go made'; exit 1; }
	@test -z "$$(git status --porcelain --untracked-files=all -- internal go.mod go.sum tools)" || { git status --short; echo 'Untracked generated files'; exit 1; }

## ---- Checks ----------------------------------------------------------------------------

.PHONY: lint
lint: lint-web lint-api lint-name ## Web and contract linters, and that the app's name is written once

.PHONY: fmt
fmt: ## Fix what the web linter can
	cd web && pnpm exec eslint --fix .

.PHONY: lint-go
lint-go:
	$(GOTOOL) golangci-lint run ./...

.PHONY: lint-web
lint-web:
	cd web && pnpm exec tsc -b && pnpm exec eslint .

.PHONY: lint-api
lint-api:
	cd web && pnpm exec redocly lint ../api/openapi.yaml --config ../redocly.yaml

.PHONY: lint-name
lint-name: ## No text in the web app, the server or the native apps has the name typed in (name.xcconfig)
	node web/scripts/name-check.mjs

.PHONY: design
design: ## Design system (web/design): build the previews, then check tokens, @dsCard markers, axe
	$(PNPM) build:design
	$(PNPM) check:design

.PHONY: demo
demo: ## Build the click-through and check that no made-up family or house gets into the app
	$(PNPM) build:demo
	$(PNPM) build
	@grep -rqF 'Made-up family' web/demo/dist
	@grep -rqF 'garden-gate' web/demo/dist && grep -rqF 'practice-grid' web/demo/dist
	@! grep -rlF -e 'Made-up family' -e 'demo-strip' -e 'Maple House' -e 'Tide Cottage' -e 'practice-grid' -e 'garden-gate' -e '271828' web/dist
	@! grep -q 'connected-' web/dist/sw.js

.PHONY: test
test: test-web ## Web unit tests

.PHONY: test-go
test-go: $(DB_UP) ## Go tests (race, against real Postgres)
	go test -race -count=1 ./...

.PHONY: test-web
test-web:
	cd web && pnpm exec vitest run
	node --test web/scripts/*.test.mjs

.PHONY: build-go
build-go: ## The single Go binary with the SPA embedded, in bin/app
	$(PNPM) build
	CGO_ENABLED=0 go build -tags embedweb -trimpath -o bin/app ./cmd/app

.PHONY: check-e2e-build
check-e2e-build: ## The Go e2e tag opens 127.0.0.1 to two clients only, and the release check refuses it (needs web/dist)
	CGO_ENABLED=0 go build -tags embedweb,e2e -trimpath -o bin/app-e2e ./cmd/app
	! scripts/check-release-binary.sh bin/app-e2e
	go test -tags e2e -run TestE2EBuild ./internal/egress/

.PHONY: security
security: ## pnpm audit, and osv-scanner on the lockfiles of the web, the server and the house agent
	$(PNPM) audit --audit-level=moderate
	$(GOTOOL) osv-scanner scan source -L house-agent/calendars/Cargo.lock
	$(GOTOOL) osv-scanner scan source -L web/pnpm-lock.yaml -L cloud/Cargo.lock -L cloud/package-lock.json \
		-L house-agent/Cargo.lock -L house-agent/plans/Cargo.lock -L house-agent/cameras/package-lock.json

.PHONY: security-go
security-go: ## govulncheck, and osv-scanner on the Go modules (tools included)
	$(GOTOOL) govulncheck ./...
	$(GOTOOL) osv-scanner scan source -L go.mod -L tools/go.mod

.PHONY: import-rehearsal
import-rehearsal: ## Rehearse the old app's import with fictional data (Docker); ALLOW_PENDING=1 leaves out unmapped tables
	scripts/import-rehearsal.sh

.PHONY: import-journey
import-journey: ## The rehearsal, then the release binary on the imported database: smoke.sh
	$(PNPM) build
	JOURNEY=1 scripts/import-rehearsal.sh

.PHONY: image
image: ## Build the multi-arch image (no push)
	@# Multi-platform builds need a docker-container builder; Docker Desktop's default can't.
	docker buildx inspect webapp-builder >/dev/null 2>&1 || \
		docker buildx create --name webapp-builder --driver docker-container >/dev/null
	docker buildx build --builder webapp-builder --platform $(PLATFORMS) -t $(IMAGE):dev .

.PHONY: chart
chart: ## helm lint, kubeconform -strict on every ci/ values file, chart version-bump check
	helm lint --strict $(CHART) -f $(CHART)/ci/default.yaml
	@for f in $(CHART)/ci/*.yaml; do \
		echo "kubeconform: $$f"; \
		helm template app $(CHART) -f $$f --namespace app | kubeconform -strict -summary \
			-kubernetes-version 1.34.0 \
			-schema-location default \
			-schema-location 'https://raw.githubusercontent.com/datreeio/CRDs-catalog/main/{{.Group}}/{{.ResourceKind}}_{{.ResourceAPIVersion}}.json'; \
	done
	scripts/check-chart-version.sh $(CHART)

.PHONY: house-calendars
house-agent: house-calendars
house-calendars: ## What sends the iCloud calendars from home (part of `make house-agent`): format, clippy, and its tests on 127.0.0.1
	cd house-agent/calendars && cargo fmt --check
	cd house-agent/calendars && cargo clippy --locked --all-targets -- -D warnings
	cd house-agent/calendars && cargo test --locked

.PHONY: cloud
cloud: ## The server in cloud/ (not in `make ci`, its own workflow runs it; needs rustup, Node and worker-build): generated code, format, clippy, tests, then the built Worker's tests
	cd cloud && cargo xtask gen --check
	cd cloud && cargo fmt --all --check
	cd cloud && cargo clippy --locked --workspace --exclude opencozy --all-targets -- -D warnings
	cd cloud && cargo clippy --locked --package opencozy --target wasm32-unknown-unknown -- -D warnings
	cd cloud && cargo clippy --locked --package opencozy --target wasm32-unknown-unknown --features local -- -D warnings
	cd cloud && cargo test --locked --workspace --exclude opencozy
	cd cloud && npm ci && npm test

.PHONY: house-agent
house-agent: ## The house agent and plans reader: format, clippy and tests on loopback
	cd house-agent && cargo fmt --all --check
	cd house-agent && cargo clippy --locked --workspace --all-targets -- -D warnings
	cd house-agent && cargo test --locked --workspace
	cd house-agent/plans && cargo fmt --all --check
	cd house-agent/plans && cargo clippy --locked --all-targets -- -D warnings
	cd house-agent/plans && cargo test --locked

.PHONY: ci
ci: gen-check lint design test demo security ## What CI runs for the web app, design system and contract
	@echo 'make ci: all checks passed'

.PHONY: ci-go
ci-go: gen-check-go lint-go test-go security-go import-journey check-e2e-build chart image ## What CI runs when the frozen Go server changes
	@echo 'make ci-go: all checks passed'
