.DEFAULT_GOAL := dev

.PHONY: dev stop logs db db-stop test test-link-processing record-link-processing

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

test:
	docker compose up --build --wait api
	@api_address=$$(docker compose port api 8080) && test -n "$$api_address" && \
		LOGIN_TEST_API_URL="http://$$api_address" REGISTRATION_TEST_API_URL="http://$$api_address" \
		go -C backend/api test -tags integration -count=1 ./...

test-link-processing:
	PHASE="$(PHASE)" sh scripts/test-link-processing.sh test

record-link-processing:
	SPEC="$(SPEC)" sh scripts/test-link-processing.sh record
