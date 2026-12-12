.DEFAULT_GOAL := dev

.PHONY: dev stop logs db db-stop check build test test-link-processing record-link-processing ralph test-ralph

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
	node --test tools/ralph/*.test.ts

ralph:
	@test -n "$(PHASE)" || (echo 'Usage: make ralph PHASE=2'; exit 1)
	node tools/ralph/ralph.ts --phase "$(PHASE)"

build:
	docker compose build

test:
	sh scripts/test-link-processing.sh api

test-link-processing:
	PHASE="$(PHASE)" sh scripts/test-link-processing.sh test

record-link-processing:
	SPEC="$(SPEC)" sh scripts/test-link-processing.sh record
