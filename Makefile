# Network Management. Run `make help`.
GO        ?= go
NODE_DIR  := web
VERSION   ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo 0.0.0-dev)
COMMIT    ?= $(shell git rev-parse --short HEAD 2>/dev/null || echo dev)
BUILT     ?= $(shell date -u +%Y-%m-%dT%H:%M:%SZ)
LDFLAGS   := -s -w -X github.com/jooservices/network-management/internal/version.Version=$(VERSION) -X github.com/jooservices/network-management/internal/version.Commit=$(COMMIT) -X github.com/jooservices/network-management/internal/version.Built=$(BUILT)
CATALOG_SOURCE ?=
CATALOG_OVERLAY ?= catalog/overlay
CATALOG_OUT ?= internal/catalog/pack/data
CATALOG_VERSION ?=

.PHONY: help lint-golangci test-cover coverage-gate dev dev-down dev-keys web-deps test-db image image-icmp-test test lint lint-go test-go test-testfail image-testfail generate generate-check api-lint api-lint-test build web run clean ci catalog-pack

help: ## Show this list
	@grep -E '^[a-z-]+:.*##' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  %-10s %s\n", $$1, $$2}'

# The web dependencies are installed (npm ci) once, and again when web/package-lock.json changes, by every target that needs them.
WEB_DEPS := $(NODE_DIR)/node_modules/.package-lock.json
$(WEB_DEPS): $(NODE_DIR)/package-lock.json
	cd $(NODE_DIR) && npm ci

web-deps: $(WEB_DEPS) ## Install the web dependencies (npm ci) when they are missing or package-lock.json changed

dev: dev-keys web-deps ## Start PostgreSQL, Prometheus and Grafana (unless NETMGMT_DATABASE_URL / NETMGMT_PROMETHEUS_URL point elsewhere), then the backend with air hot reload and Vite
	@./deploy/dev.sh up

dev-down: ## Stop the services that make dev started (the data stays; add -v to docker compose down to delete it)
	@./deploy/dev.sh down

test-db: ## Run every Go test, including the database tests, against the PostgreSQL of docker compose (started when needed)
	@./deploy/dev.sh test-db

dev-keys: ## Create the vault key file for development, .tmp/dev.kek (ignored by Git); an existing key is never replaced
	@mkdir -p .tmp
	@if [ -e .tmp/dev.kek ]; then echo ".tmp/dev.kek exists"; else umask 077 && $(GO) run ./cmd/netmgmt kek create > .tmp/dev.kek && echo "created .tmp/dev.kek"; fi

image: ## Build the application image, netmgmt:<commit> and netmgmt:dev
	docker build --build-arg VERSION=$(VERSION) --build-arg COMMIT=$(COMMIT) --build-arg BUILT=$(BUILT) -t netmgmt:$(COMMIT) -t netmgmt:dev .

IMAGE ?= netmgmt:dev
image-icmp-test: ## The image sends ICMP as the non-root user with NET_RAW, and does not even start without it (JOONETM-306; used by CI)
	docker run --rm --network host --cap-add NET_RAW $(IMAGE) diag icmp 127.0.0.1
	@if docker run --rm --network host --cap-drop NET_RAW $(IMAGE) diag icmp 127.0.0.1 >/dev/null 2>&1; then echo "ICMP worked without NET_RAW"; exit 1; fi
	@echo "image-icmp-test: ok"

test-go: ## Run Go tests with the race detector (set NETMGMT_TEST_DATABASE_URL to include the database tests)
	$(GO) test -race -count=1 ./...

test-testfail: ## Run the HTTP tests of the binary built with the build tag testfail
	$(GO) test -race -count=1 -tags testfail ./internal/platform/http/...

image-testfail: ## Build the Docker image tagged testfail-<sha>, where NETMGMT_TEST_FAIL_READY=1 makes /api/v1/health/ready answer 503 (used by JOONETM-311)
	docker build --build-arg GO_TAGS=testfail --build-arg VERSION=$(VERSION) --build-arg COMMIT=$(COMMIT) --build-arg BUILT=$(BUILT) -t netmgmt:testfail-$(COMMIT) .

test-cover: ## Go tests with the race detector and a coverage profile (coverage.out); set NETMGMT_TEST_DATABASE_URL to include the database tests
	$(GO) test -race -count=1 -covermode=atomic -coverprofile=coverage.out ./...

BASE ?= develop

coverage-gate: ## Check that each Go package changed since origin/$(BASE) has 80% coverage (or does not fall below its baseline); run make test-cover first
	$(GO) run ./tools/coveragegate -profile coverage.out -baseline tools/coveragegate/baseline.txt $(if $(GITHUB_STEP_SUMMARY),-summary $(GITHUB_STEP_SUMMARY)) $$(tools/coveragegate/changed-packages.sh $(BASE))

GOLANGCI ?= github.com/golangci/golangci-lint/v2/cmd/golangci-lint@v2.15.0

lint-golangci: ## errcheck, gosec, revive and depguard (module boundaries) on the Go code changed since origin/$(BASE); existing findings do not fail it
	$(GO) run $(GOLANGCI) run --config .golangci.yml --new-from-merge-base=origin/$(BASE) ./...

test: test-go web-deps ## Go tests, then the web tests
	@if [ -f $(NODE_DIR)/package.json ]; then cd $(NODE_DIR) && npm test --silent; fi

lint-go: ## go vet and gofmt check (what the CI backend job runs)
	$(GO) vet ./...
	@test -z "$$(gofmt -l cmd internal migrations)" || (echo "gofmt needed:"; gofmt -l cmd internal migrations; exit 1)

lint: lint-go web-deps ## go vet, gofmt check and the web linter
	@if [ -f $(NODE_DIR)/package.json ]; then cd $(NODE_DIR) && npm run lint --silent; fi

ci: ## Run locally exactly what the CI runs (workflow lint, vet, gofmt, race tests, web lint/typecheck/test/build). Run it before every push.
	$(GO) run github.com/rhysd/actionlint/cmd/actionlint@v1.7.12
	$(MAKE) api-lint api-lint-test generate-check
	$(MAKE) lint
	$(GO) test -race -count=1 ./...
	cd $(NODE_DIR) && npm run typecheck --silent && npm test --silent && npm run build --silent

OAPI_CODEGEN ?= github.com/oapi-codegen/oapi-codegen/v2/cmd/oapi-codegen@v2.9.0
OPENAPI_TS   ?= openapi-typescript@7.13.0
SPECTRAL     ?= @stoplight/spectral-cli@6.15.0

generate: web-deps ## Regenerate the Go server interfaces, the TypeScript client types and the MSW handlers from api/openapi.yaml
	$(GO) run $(OAPI_CODEGEN) -config api/oapi-codegen.yaml api/openapi.yaml
	cd $(NODE_DIR) && npx --yes $(OPENAPI_TS) ../api/openapi.yaml -o src/api/generated/schema.d.ts && node scripts/generate-msw.mjs

generate-check: generate ## Fail when the generated code is out of date with api/openapi.yaml (what the CI contract job runs)
	@test -z "$$(git status --porcelain -- internal/platform/http/api $(NODE_DIR)/src/api/generated $(NODE_DIR)/src/mocks/generated)" || (echo "generated code is out of date; run make generate and commit the result"; git status --short -- internal/platform/http/api $(NODE_DIR)/src/api/generated $(NODE_DIR)/src/mocks/generated; exit 1)

api-lint: ## Spectral lint of api/openapi.yaml
	npx --yes $(SPECTRAL) lint api/openapi.yaml

api-lint-test: ## Spectral accepts a valid fixture and rejects a missing and an unknown x-permission
	npx --yes $(SPECTRAL) lint api/testdata/spectral/valid.yaml
	@if npx --yes $(SPECTRAL) lint api/testdata/spectral/no-permission.yaml >/dev/null 2>&1; then echo "Spectral accepted an operation without x-permission"; exit 1; fi
	@if npx --yes $(SPECTRAL) lint api/testdata/spectral/unknown-permission.yaml >/dev/null 2>&1; then echo "Spectral accepted an unknown x-permission"; exit 1; fi
	@echo "api-lint-test: ok"

catalog-pack: ## Build the versioned catalog pack from a local NetBox device-type-library checkout
	@test -n "$(CATALOG_SOURCE)" || (echo "set CATALOG_SOURCE to a local device-type-library checkout"; exit 1)
	@test -n "$(CATALOG_VERSION)" || (echo "set CATALOG_VERSION to yyyy.mm.n (for example 2026.11.1)"; exit 1)
	$(GO) run ./tools/catalogpack -source "$(CATALOG_SOURCE)" -overlay "$(CATALOG_OVERLAY)" -out "$(CATALOG_OUT)" -version "$(CATALOG_VERSION)"

web: ## Build the web app and copy it next to the binary
	@if [ -f $(NODE_DIR)/package.json ]; then cd $(NODE_DIR) && npm ci && npm run build && rm -rf ../internal/webui/dist && cp -r dist ../internal/webui/dist; else echo "web/ not present yet"; fi

build: web ## Build the single binary into bin/netmgmt
	$(GO) build -trimpath -ldflags "$(LDFLAGS)" -o bin/netmgmt ./cmd/netmgmt

run: ## Run the binary (needs NETMGMT_DATABASE_URL)
	$(GO) run ./cmd/netmgmt

clean:
	rm -rf bin web/dist
