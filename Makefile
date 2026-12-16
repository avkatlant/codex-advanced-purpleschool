.DEFAULT_GOAL := dev

.PHONY: dev stop logs db db-stop check build test test-link-processing record-link-processing ralph ralph-logs test-ralph test-deadlines

dev:
	docker compose up --build --wait

stop:
	docker compose stop

logs:
	docker compose logs -f

db:
	docker compose up -d --wait postgres

db-stop:
	docker compose stop postgres

check:
	go -C backend/api vet ./...
	go -C backend/worker vet ./...
	pnpm --dir web lint
	pnpm --dir web typecheck
	$(MAKE) test-ralph
ifneq ($(RALPH_AGENT),1)
	$(MAKE) test-link-processing PHASE=1
endif

test-ralph:
	node --test tools/ralph/*.test.ts scripts/*.test.ts

ralph:
	@test -n "$(PHASE)" || (echo 'Usage: make ralph PHASE=2'; exit 1)
	node tools/ralph/ralph.ts --phase "$(PHASE)"

ralph-logs:
	@case "$$PHASE" in ''|0*|*[!0-9]*) echo 'Usage: make ralph-logs PHASE=3' >&2; exit 1;; esac; \
	branch=\"ralph/phase-$$PHASE\"; \
	log=$$(grep -lF '"check-ref-format" "--branch" '"$$branch" .ralph/runs/*/run.log 2>/dev/null | sort | tail -n 1); \
	test -n "$$log" || { echo "Лог Ralph для фазы $$PHASE не найден" >&2; exit 1; }; \
	exec tail -n 100 -f "$$log"

build:
	docker compose --profile browser build

test:
	sh scripts/test-link-processing.sh api

test-deadlines:
	sh scripts/test-link-processing.sh deadlines

test-link-processing:
	PHASE="$(PHASE)" sh scripts/test-link-processing.sh test

record-link-processing:
	SPEC="$(SPEC)" sh scripts/test-link-processing.sh record
