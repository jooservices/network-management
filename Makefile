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

.PHONY: help dev test lint lint-go test-go generate build web run clean ci catalog-pack

help: ## Show this list
	@grep -E '^[a-z-]+:.*##' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  %-10s %s\n", $$1, $$2}'

dev: ## Start PostgreSQL and Prometheus (unless NETMGMT_DATABASE_URL / NETMGMT_PROMETHEUS_URL point elsewhere), then run the backend
	@./deploy/dev.sh

test-go: ## Run Go tests with the race detector (set NETMGMT_TEST_DATABASE_URL to include the database tests)
	$(GO) test -race -count=1 ./...

test: test-go ## Go tests, then the web tests
	@if [ -f $(NODE_DIR)/package.json ]; then cd $(NODE_DIR) && npm test --silent; fi

lint-go: ## go vet and gofmt check (what the CI backend job runs)
	$(GO) vet ./...
	@test -z "$$(gofmt -l cmd internal migrations)" || (echo "gofmt needed:"; gofmt -l cmd internal migrations; exit 1)

lint: lint-go ## go vet, gofmt check and the web linter
	@if [ -f $(NODE_DIR)/package.json ]; then cd $(NODE_DIR) && npm run lint --silent; fi

ci: ## Run locally exactly what the CI runs (workflow lint, vet, gofmt, race tests, web lint/typecheck/test/build). Run it before every push.
	$(GO) run github.com/rhysd/actionlint/cmd/actionlint@v1.7.12
	python3 -c "import yaml;yaml.safe_load(open('api/openapi.yaml'))"
	$(MAKE) lint
	$(GO) test -race -count=1 ./...
	cd $(NODE_DIR) && npm run typecheck --silent && npm test --silent && npm run build --silent

generate: ## Regenerate code from api/openapi.yaml (added by JOONETM-290)
	@echo "nothing to generate yet"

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
