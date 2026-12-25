# Variables come from .env (created from .env.example on first use), but a DB_PORT set in the
# environment wins: .env's is the shared database.
ENV_DB_PORT := $(DB_PORT)
-include .env
ifneq ($(ENV_DB_PORT),)
DB_PORT := $(ENV_DB_PORT)
endif
export

.PHONY: db-up db-down backend-migrate backend-dev backend-check backend-test

.env:
	cp .env.example .env
	@echo "created .env from .env.example"

db-up: .env
	@docker info >/dev/null 2>&1 || { echo "Docker is not running: start Docker Desktop (open -a Docker) and retry."; exit 1; }
	docker compose up -d --wait db

db-down:
	docker compose down

backend-migrate: .env
	cd backend && DB_ROLE=owner uv run python manage.py migrate

backend-dev: backend-migrate
	cd backend && uv run python manage.py runserver

# Both pytest targets hold a lock: two runs share one test database per xdist worker and deadlock.
LOCK = sh ../scripts/with-lock.sh pytest

backend-check: db-up
	cd backend && uv run ruff check . && uv run ruff format --check . && $(LOCK) uv run pytest -n auto

# Fast loop: every worker keeps its test database between runs. After a new migration, or when
# the schema looks stale: make backend-test ARGS=--create-db
backend-test: db-up
	cd backend && $(LOCK) uv run pytest -n auto --reuse-db $(ARGS)

.PHONY: lock-test frontend-dev frontend-check api-client

lock-test:
	sh scripts/with-lock-test.sh
	sh scripts/red-test.sh
	sh scripts/env-port-test.sh
	sh scripts/ci-parts-test.sh

# The SPA's API contract: the schema and its TypeScript types, both committed (review the diff).
# openapi-typescript drives the TypeScript 5 compiler API (TypeScript 7 ships none), so it runs
# with its own pinned TypeScript, apart from the app's.
OPENAPI_TS = cd frontend && pnpm dlx --package openapi-typescript@7.13.0 --package typescript@5.9.3 openapi-typescript src/api/openapi.json

api-client: .env
	cd backend && uv run python manage.py spectacular --format openapi-json --file ../frontend/src/api/openapi.json
	$(OPENAPI_TS) -o src/api/schema.d.ts

frontend-dev:
	pnpm --dir frontend install --frozen-lockfile
	pnpm --dir frontend dev

frontend-check:
	pnpm --dir frontend install --frozen-lockfile
	pnpm --dir frontend lint
	pnpm --dir frontend typecheck
	$(OPENAPI_TS) -o src/api/.schema.check.d.ts >/dev/null
	diff -q frontend/src/api/schema.d.ts frontend/src/api/.schema.check.d.ts >/dev/null || { rm frontend/src/api/.schema.check.d.ts; echo "frontend/src/api/schema.d.ts is stale: run make api-client"; exit 1; }
	rm frontend/src/api/.schema.check.d.ts
	pnpm --dir frontend test

.PHONY: check smoke
check: lock-test backend-check frontend-check smoke

# The running app on a fresh database (scripts/smoke.sh): what stubbed tests cannot see.
smoke: .env
	@docker info >/dev/null 2>&1 || { echo "Docker is not running: start Docker Desktop (open -a Docker) and retry."; exit 1; }
	sh scripts/smoke.sh

.PHONY: hooks review-diff red
# Once per clone: use the versioned git hooks in .githooks/.
hooks:
	git config core.hooksPath .githooks

# Diff for a reviewer agent (it cannot run git): make review-diff BASE=<sha> NAME=<slice>
review-diff:
	@mkdir -p .scratch/review
	git diff $(BASE)..HEAD > .scratch/review/$(NAME).diff
	@echo ".scratch/review/$(NAME).diff"

# Prove a test goes red without a guard (CODING_STANDARDS.md "Tests"): replace OLD with NEW in
# FILE once, run RUN (default: the backend tests matching K), put FILE back as it was. Git is not
# involved: FILE may have changes of its own.
# make red FILE=backend/audit/views.py OLD='if grant is None:' NEW='if False:' K=needs_a_grant
# make red FILE=frontend/src/api/client.ts OLD='api.use(csrf);' NEW='' RUN="pnpm --dir frontend exec vitest run -t 'CSRF'"
RUN ?= cd backend && $(LOCK) uv run pytest -q -k "$$K"
red:
	@# FILE, OLD and NEW come from the environment (the top-level export), so quotes in them are safe.
	@kept=$$(mktemp) && cp -p "$$FILE" "$$kept" || exit 1; \
	trap 'cp -p "$$kept" "$$FILE"; rm -f "$$kept"' EXIT; trap 'exit 130' INT TERM; \
	python3 -c "import os; p, a, b = (os.environ[k] for k in ('FILE', 'OLD', 'NEW')); s = open(p).read(); assert a in s, 'OLD not found'; open(p, 'w').write(s.replace(a, b, 1))" || exit 1; \
	($(RUN)) 2>&1 | grep -E "passed|failed|Tests " | tail -2

.PHONY: backup restore-drill
# Backups of the compose database (docs/slices/slice-9.md); the scripts run inside its container
# as the superuser (a backup must bypass RLS) and the files land in ./backups.
backup:
	docker compose exec -T db rm -rf /tmp/backup
	docker compose exec -T -u postgres -e PGDATABASE=$(DB_NAME) db sh -s -- /tmp/backup < scripts/backup.sh
	mkdir -p backups && docker compose cp db:/tmp/backup/. backups/
	docker compose exec -T db rm -rf /tmp/backup

# make restore-drill DUMP=backups/<name>.dump
restore-drill:
	docker compose exec -T db mkdir -p /tmp/drill
	docker compose cp "$$DUMP" db:/tmp/drill/
	docker compose cp "$${DUMP%.dump}.manifest" db:/tmp/drill/
	docker compose exec -T -u postgres -e PGDATABASE=$(DB_NAME) -e DB_APP_USER=$(DB_APP_USER) db sh -s -- "/tmp/drill/$$(basename "$$DUMP")" < scripts/restore-drill.sh; \
	  status=$$?; docker compose exec -T db rm -rf /tmp/drill; exit $$status
