.PHONY: help install setup dev start test coverage lint format fix check validate audit outdated db-up db-down db-logs db-status db-key

.DEFAULT_GOAL := help

help:
	@echo "make setup      - Initialize project"
	@echo "make dev        - Start development"
	@echo "make start      - Start server"
	@echo "make fix        - Fix lint and formatting"
	@echo "make format     - Format all files"
	@echo "make lint       - Check code quality"
	@echo "make test       - Run tests"
	@echo "make coverage   - Run coverage"
	@echo "make validate   - Run all checks"
	@echo "make audit      - Security audit"
	@echo "make outdated   - Check dependencies"
	@echo "make db-up      - Start MySQL"
	@echo "make redis-up / redis-down / redis-status - Manage local Redis"
	@echo "make db-down    - Stop MySQL"
	@echo "make db-logs    - Database logs"
	@echo "make db-status  - Database status"
	@echo "make coverage-report - Export LCOV and HTML"
	@echo "make integration - Run MySQL tests"
	@echo "make migrate - Apply schema migrations"
	@echo "make benchmark - Local HTTP benchmark"
	@echo "make explain - SQL execution plans"
	@echo "make image - Build production image"
	@echo "make quality - Enforce coverage thresholds"
	@echo "make architecture / api-lint / deprecated - Built-in quality checks"
	@echo "make tools-install - Install locked analysis tools (see tools/README.md)"
	@echo "make security / sbom / image-scan - Security checks"
	@echo "make monitoring / monitoring-down - Optional local dashboards"
	@echo "make scalar - Optional modern API reference"
	@echo "make doctor - Runtime and Docker checks"

install:
	npm ci

setup: install
	node scripts/setup.js
	$(MAKE) db-up
	$(MAKE) redis-up
	$(MAKE) db-key
	$(MAKE) migrate

dev:
	$(MAKE) db-up
	$(MAKE) redis-up
	$(MAKE) db-key
	$(MAKE) migrate
	npm run dev

start:
	npm start

test:
	npm test

coverage:
	npm run test:coverage

lint:
	npm run lint

format:
	npm run format

fix:
	npm run lint:fix
	npm run format

check:
	npm run check

validate:
	npm run format:check
	npm run lint
	npm run check
	npm run architecture
	npm run api:lint
	npm run test:deprecated
	npm audit

audit:
	npm audit

outdated:
	npm outdated

db-up:
	docker compose up -d --wait mysql

db-down:
	npm run db:down

.PHONY: redis-up redis-down redis-status
redis-up:
	docker compose up -d --wait redis

redis-down:
	docker compose stop redis

redis-status:
	docker compose exec -T redis redis-cli ping

db-logs:
	npm run db:logs

db-status:
	npm run db:status

db-key:
	mkdir -p certs
	docker compose cp mysql:/var/lib/mysql/public_key.pem ./certs/mysql-public-key.pem

.PHONY: coverage-report integration migrate
coverage-report:
	npm run test:coverage:html
	@echo "Reports: coverage/index.html and coverage/lcov.info"

integration:
	npm run test:integration

migrate:
	npm run db:migrate

.PHONY: benchmark explain image quality
benchmark:
	npm run benchmark

explain:
	npm run db:explain

image:
	docker build -t mysql-node-express:local .

.PHONY: image-smoke
image-smoke:
	node --env-file=.env scripts/smoke-container.js

quality:
	npm run test:quality

.PHONY: coverage-integration
coverage-integration:
	npm run test:coverage:integration

.PHONY: architecture api-lint deprecated tools-install dead-code duplicates architecture-deep api-lint-full api-html deprecated-static types api-breaking security image-scan sbom
architecture:
	npm run architecture

api-lint:
	npm run api:lint

deprecated:
	npm run test:deprecated

tools-install:
	npm ci --prefix tools

dead-code:
	tools/node_modules/.bin/knip --config tools/knip.json

duplicates:
	tools/node_modules/.bin/jscpd src scripts test integration

architecture-deep:
	tools/node_modules/.bin/depcruise --config tools/depcruise.cjs src

api-lint-full:
	tools/node_modules/.bin/redocly lint --config tools/redocly.yaml src/config/openapi.json

api-html:
	mkdir -p coverage
	tools/node_modules/.bin/redocly build-docs --config tools/redocly.yaml src/config/openapi.json -o coverage/api.html

deprecated-static:
	tools/node_modules/.bin/eslint --config tools/deprecated.config.mjs src scripts

types:
	tools/node_modules/.bin/tsc --project jsconfig.json

api-breaking:
	BASE_REF="$(or $(BASE_REF),v2.0.0)" sh scripts/api-breaking.sh

security:
	npm audit
	semgrep scan --config p/default --config p/owasp-top-ten --error src
	gitleaks git --redact .
	trivy fs --severity HIGH,CRITICAL --exit-code 1 --skip-dirs node_modules --skip-dirs tools/node_modules --skip-dirs .local --skip-dirs certs --skip-files .env --skip-files ".env.*" .

image-scan: image
	trivy image --severity HIGH,CRITICAL --exit-code 1 mysql-node-express:local

sbom:
	mkdir -p coverage
	npm sbom --sbom-format=cyclonedx --omit=dev > coverage/sbom.json

.PHONY: monitoring monitoring-down monitoring-logs doctor
monitoring:
	node scripts/monitoring-setup.js
	docker compose -p mysql-express-monitoring -f monitoring/compose.yaml up -d
	@echo "Grafana: http://localhost:3002 | Prometheus: http://localhost:9090"

monitoring-down:
	docker compose -p mysql-express-monitoring -f monitoring/compose.yaml down

monitoring-logs:
	docker compose -p mysql-express-monitoring -f monitoring/compose.yaml logs -f

doctor:
	node --version
	npm --version
	docker compose version
	docker info --format '{{.ServerVersion}}'

.PHONY: scalar
scalar: tools-install
	@echo "Restart API, then visit http://localhost:3331/reference"
