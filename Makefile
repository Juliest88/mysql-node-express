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
	@echo "make db-down    - Stop MySQL"
	@echo "make db-logs    - Database logs"
	@echo "make db-status  - Database status"
	@echo "make coverage-report - Export LCOV"
	@echo "make integration - Run MySQL tests"
	@echo "make migrate - Record schema baseline"

install:
	npm ci

setup: install
	node scripts/setup.js
	$(MAKE) db-up
	$(MAKE) db-key
	$(MAKE) migrate

dev:
	$(MAKE) db-up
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
	npm test
	npm audit

audit:
	npm audit

outdated:
	npm outdated

db-up:
	npm run db:up

db-down:
	npm run db:down

db-logs:
	npm run db:logs

db-status:
	npm run db:status

db-key:
	mkdir -p certs
	docker compose cp mysql:/var/lib/mysql/public_key.pem ./certs/mysql-public-key.pem

.PHONY: coverage-report integration migrate
coverage-report:
	npm run test:coverage:lcov
	@echo "LCOV report: coverage/lcov.info"

integration:
	npm run test:integration

migrate:
	npm run db:migrate
