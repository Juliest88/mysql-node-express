SHELL := /bin/sh
.DEFAULT_GOAL := help

# --- Paths and names ---

TOOLS_BIN        := tools/node_modules/.bin
OPENAPI_SPEC     := src/config/openapi.json
COVERAGE_DIR     := coverage
IMAGE_TAG        := mysql-node-express:local
DEFAULT_BASE_REF := v2.0.0

# --- Commands ---

COMPOSE            := docker compose
MONITORING_COMPOSE := $(COMPOSE) -p mysql-express-monitoring -f monitoring/compose.yaml
REDOCLY            := $(TOOLS_BIN)/redocly
REDOCLY_FLAGS      := --config tools/redocly.yaml
TRIVY_GATE         := --severity HIGH,CRITICAL --exit-code 1

.PHONY: help
help: ## Show available targets
	@grep -E '^[a-zA-Z0-9_-]+:.*##' $(MAKEFILE_LIST) \
		| awk 'BEGIN {FS = ":.*## "}; {printf "  \033[36m%-22s\033[0m %s\n", $$1, $$2}'

# --- Lifecycle ---

.PHONY: install infra-up setup dev start build

install: ## Install runtime dependencies
	npm ci

infra-up: ## Start MySQL, Redis, keys, and migrations in order
	$(MAKE) db-up
	$(MAKE) redis-up
	$(MAKE) db-key
	$(MAKE) migrate

setup: install ## Initialize project and local infrastructure
	node scripts/setup.ts
	$(MAKE) infra-up

dev: ## Start infrastructure and development server
	$(MAKE) infra-up
	npm run dev

build: ## Compile the production application and migration CLI
	npm run build

start: build ## Build and start the production server
	npm start

# --- Formatting & Static Checks ---

.PHONY: fix format lint architecture conventions api-preflight api-lint deprecated types

fix: ## Auto-fix lint and formatting
	npm run lint:fix
	npm run format

format: ## Format all files
	npm run format

lint: ## Check ESLint rules
	npm run lint

conventions: ## Enforce source filename conventions
	node scripts/architecture/conventions.ts

architecture: ## Validate module layer boundaries
	npm run architecture

api-preflight: ## Check local OpenAPI rules before resolving references
	npm run api:preflight

api-lint: ## Run the OpenAPI preflight and Redocly
	npm run api:lint

deprecated: ## Run tests with deprecation errors enabled
	npm run test:deprecated

types: ## Check TypeScript across the app, tools, and tests
	npm run typecheck

# --- Testing & Gates ---

.PHONY: test coverage coverage-report quality integration coverage-integration \
	validate verify verify-integration

test: ## Run unit test suite
	npm test

coverage: ## Run test coverage
	npm run test:coverage

coverage-report: ## Export LCOV and HTML coverage reports
	npm run test:coverage:html
	@echo "Reports: $(COVERAGE_DIR)/index.html and $(COVERAGE_DIR)/lcov.info"

quality: ## Enforce 100% coverage quality gate
	npm run test:quality

integration: ## Run MySQL and Redis integration tests
	npm run test:integration

coverage-integration: ## Run integration test coverage
	npm run test:coverage:integration

validate: types ## Run TypeScript, format, lint, architecture, OpenAPI, tests, and audit
	npm run format:check
	npm run lint
	npm run architecture
	$(MAKE) conventions
	npm run api:lint
	npm run test:deprecated
	npm audit

verify: validate quality ## Run local validation and enforce coverage

verify-integration: ## Run local verification followed by integration tests
	$(MAKE) verify
	$(MAKE) integration

# --- Database & Redis ---

.PHONY: db-up db-down db-logs db-status db-key migrate explain \
	redis-up redis-down redis-status

db-up: ## Start MySQL; application tables are created by make migrate
	$(COMPOSE) up -d --wait mysql

db-down: ## Stop MySQL container
	npm run db:down

db-logs: ## Tail database logs
	npm run db:logs

db-status: ## Show database container status
	npm run db:status

db-key: ## Export MySQL RSA public key for local caching_sha2_password auth
	mkdir -p certs
	$(COMPOSE) cp mysql:/var/lib/mysql/public_key.pem ./certs/mysql-public-key.pem

migrate: ## Apply schema migrations
	npm run db:migrate

explain: ## Inspect SQL execution plans
	npm run db:explain

redis-up: ## Start Redis container
	$(COMPOSE) up -d --wait redis

redis-down: ## Stop Redis container
	$(COMPOSE) stop redis

redis-status: ## Ping Redis container
	$(COMPOSE) exec -T redis redis-cli ping

# --- Deep Analysis Tools ---

.PHONY: tools-install dead-code duplicates architecture-deep architecture-parity api-lint-full api-lint-parity \
	api-html deprecated-static api-breaking

tools-install: ## Install locked analysis tools (see tools/README.md)
	npm ci --prefix tools

dead-code: ## Check unused files and exports with knip
	$(TOOLS_BIN)/knip --config tools/knip.json

duplicates: ## Check code duplication with jscpd
	$(TOOLS_BIN)/jscpd src scripts test integration

architecture-deep: ## Validate dependency graph with dependency-cruiser
	$(TOOLS_BIN)/depcruise --config tools/depcruise.mjs src

architecture-parity: architecture-deep ## Compare the architecture scanners on a fixture suite
	node --test tools/architecture-parity.test.mjs

api-lint-full: api-lint ## Alias for the full OpenAPI lint pipeline

api-lint-parity: ## Run OpenAPI tooling regression fixtures
	node --test tools/redocly-parity.test.mjs

api-html: api-preflight ## Build static OpenAPI HTML docs
	mkdir -p $(COVERAGE_DIR)
	$(REDOCLY) build-docs $(REDOCLY_FLAGS) $(OPENAPI_SPEC) -o $(COVERAGE_DIR)/api.html

deprecated-static: ## Run static deprecation ESLint rules
	$(TOOLS_BIN)/eslint --config tools/deprecated.config.mjs src scripts

api-breaking: ## Check OpenAPI breaking changes against BASE_REF
	BASE_REF="$(or $(BASE_REF),$(DEFAULT_BASE_REF))" sh scripts/api/api-breaking.sh

# --- Security, Containers & Ops ---

.PHONY: audit outdated security image image-smoke image-scan sbom benchmark \
	monitoring monitoring-down monitoring-logs doctor scalar

audit: ## Run npm dependency audit
	npm audit

outdated: ## Check outdated npm dependencies
	npm outdated

security: audit ## Run audit, Semgrep, Gitleaks, and Trivy filesystem scan
	semgrep scan --config p/default --config p/owasp-top-ten --error src
	gitleaks git --redact .
	trivy fs $(TRIVY_GATE) \
		--skip-dirs node_modules --skip-dirs tools/node_modules \
		--skip-dirs .local --skip-dirs certs \
		--skip-files .env --skip-files ".env.*" .

image: ## Build production Docker image
	docker build -t $(IMAGE_TAG) .

image-smoke: ## Run smoke tests against built container
	node --env-file=.env scripts/deployment/smoke-container.ts

image-scan: image ## Scan Docker image for HIGH/CRITICAL vulnerabilities
	trivy image $(TRIVY_GATE) --ignorefile .trivyignore.yaml --show-suppressed $(IMAGE_TAG)

sbom: ## Generate CycloneDX SBOM
	mkdir -p $(COVERAGE_DIR)
	npm sbom --sbom-format=cyclonedx --omit=dev > $(COVERAGE_DIR)/sbom.json

benchmark: ## Run local HTTP benchmark
	npm run benchmark

monitoring: ## Start local Prometheus and Grafana stack
	node scripts/monitoring/monitoring-setup.ts
	$(MONITORING_COMPOSE) up -d
	@echo "Grafana: http://localhost:3002 | Prometheus: http://localhost:9090"

monitoring-down: ## Stop monitoring stack
	$(MONITORING_COMPOSE) down

monitoring-logs: ## Tail monitoring stack logs
	$(MONITORING_COMPOSE) logs -f

doctor: ## Check local Node, npm, and Docker versions
	node --version
	npm --version
	$(COMPOSE) version
	docker info --format '{{.ServerVersion}}'

scalar: tools-install ## Install Scalar API reference bundle
	@echo "Restart API, then visit http://localhost:3331/reference"
