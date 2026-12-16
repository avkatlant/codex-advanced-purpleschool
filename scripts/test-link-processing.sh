#!/bin/sh
set -eu

cd "$(dirname "$0")/.."
mode=${1:-test}
case "$mode" in
  test|record|api|deadlines) ;;
  *) echo "Unknown mode: $mode" >&2; exit 1 ;;
esac
phase=${PHASE:-1}
case "$phase" in
  ''|0*|*[!0-9]*) echo "PHASE must be a positive integer" >&2; exit 1 ;;
esac
if [ "$mode" = record ] && [ -z "${SPEC:-}" ]; then
  echo "Specify SPEC=<file.spec.ts>" >&2
  exit 1
fi

# Each invocation owns only its disposable stack; development services are untouched.
project="readlater-test-$$"
# Do not reuse development credentials, even when running phase 1 or API-only tests.
S3_TEST_ROOT_USER=$(openssl rand -hex 16)
S3_TEST_ROOT_PASSWORD=$(openssl rand -hex 32)
export S3_TEST_ROOT_USER S3_TEST_ROOT_PASSWORD
compose() {
  docker compose --env-file /dev/null -p "$project" -f compose.test.yaml "$@"
}
cleanup() {
  result=$?
  if [ "$result" -ne 0 ]; then
    compose ps -a || true
    compose --profile browser logs --no-color --tail 200 worker extractor fetch-egress extractor-browser || true
    compose exec -T postgres psql -U readlater_test -d readlater_test -c \
      'SELECT attempt_no,status,error_code,error_stage,requested_at,started_at,deadline_at,finished_at FROM material_attempts ORDER BY requested_at DESC LIMIT 30' || true
  fi
  compose --profile browser --profile s3 down --volumes --remove-orphans
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
set_deadline() {
  compose exec -T postgres psql -U readlater_test -d readlater_test -v ON_ERROR_STOP=1 -c \
    "ALTER TABLE material_attempts ALTER COLUMN deadline_at SET DEFAULT (now() + interval '$1 seconds')"
}

test_deadlines() {
  set_deadline "$1"
  compose run --rm -e QUEUE_DEADLINE_TESTS=1 -e TEST_DEADLINE="${1}s" -e PROCESSING_SOURCE_ADMIN=http://fetch-source:8082 api-tests go test -tags integration -run '^TestQueueDeadline$' -count=1 -v ./integration
  compose restart api
  compose up --build --wait worker
  compose run --rm -e PROCESSING_ERROR_TESTS=1 -e TEST_DEADLINE="${1}s" -e PROCESSING_SOURCE_ADMIN=http://fetch-source:8082 api-tests go test -tags integration -run '^Test(ProcessingErrors|ExpiredQueueNotFetched)$' -count=1 -v ./integration
}

if [ "$mode" = deadlines ]; then
  compose up --build --wait api extractor
  compose build api-tests
  test_deadlines 5
  exit 0
fi
if [ "$mode" = api ]; then
  compose up --build --wait api
  compose run --build --rm api-tests
  exit 0
fi
compose up --build --wait api web extractor
address=$(compose port web 3000)
export PLAYWRIGHT_BASE_URL="http://$address"
if [ "$mode" = record ]; then
  compose up --build --wait worker
  export PLAYWRIGHT_SOURCE_ADMIN="http://$(compose port fetch-source 8082)"
  pnpm --dir web test:e2e:record "$SPEC"
else
  compose run --build --rm api-tests
  compose exec -T extractor node --test --test-concurrency=1 test/*.test.mjs
  api_ip=$(docker inspect -f "{{(index .NetworkSettings.Networks \"${project}_default\").IPAddress}}" "$(compose ps -q api)")
  db_ip=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$(compose ps -q postgres)")
  source_ip=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$(compose ps -q fetch-source)")
  compose exec -T -e APPLICATION_API_IP="$api_ip" -e APPLICATION_DB_IP="$db_ip" -e SOURCE_IP="$source_ip" extractor node --test --test-concurrency=1 test/container/egress.test.mjs test/container/extract.test.mjs
  extractor_id=$(compose ps -q extractor)
  test "$(docker inspect -f '{{len .NetworkSettings.Networks}}' "$extractor_id")" = 1
  network_id=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.NetworkID}}{{end}}' "$extractor_id")
  test "$(docker network inspect -f '{{.Internal}}' "$network_id")" = true
  for service in extractor fetch-egress; do
    container_id=$(compose ps -q "$service")
    test "$(docker inspect -f '{{.HostConfig.ReadonlyRootfs}} {{.Config.User}} {{.HostConfig.Memory}} {{.HostConfig.PidsLimit}}' "$container_id")" = 'true node 268435456 64'
    test "$(docker inspect -f '{{.HostConfig.NanoCpus}}' "$container_id")" = 500000000
    test -z "$(docker inspect -f '{{range .Mounts}}{{if eq .Type "bind"}}bind{{end}}{{end}}' "$container_id")"
    test "$(docker inspect -f '{{len .HostConfig.PortBindings}}' "$container_id")" = 0
  done
  service_logs=$(compose logs --no-log-prefix extractor fetch-egress)
  if printf '%s' "$service_logs" | grep -Eq 'secret=hidden|token=private|PRIVATE INTERNAL RESPONSE'; then
    echo 'Sensitive upstream details appeared in loader logs' >&2
    exit 1
  fi
  pnpm --dir web test:e2e --grep-invert @processing
  # Old regressions create queued jobs; discard only this invocation's tmpfs test data.
  compose exec -T postgres psql -U readlater_test -d readlater_test -v ON_ERROR_STOP=1 -c 'TRUNCATE users CASCADE'
  compose run --build --rm worker-tests
  test_deadlines 60
  set_deadline 180
  # Fail an image attempt against genuinely unavailable storage, then restore it.
  compose stop minio
  compose run --rm -e STORAGE_UNAVAILABLE_TESTS=1 -e PROCESSING_SOURCE_ADMIN=http://fetch-source:8082 api-tests go test -tags integration -run '^TestProcessingStorageUnavailable$' -count=1 -v ./integration
  compose up --wait minio
  compose run --rm storage-init
  compose run --rm -e PROCESSING_TESTS=1 -e PROCESSING_SOURCE_ADMIN=http://fetch-source:8082 api-tests go test -tags integration -run '^TestProcessing$' -count=1 ./integration
  compose restart fetch-source
  export PLAYWRIGHT_SOURCE_ADMIN="http://$(compose port fetch-source 8082)"
  # A held source in the deletion test occupies the stack's only worker.
  pnpm --dir web test:e2e --grep @errors --workers=1
  pnpm --dir web test:e2e --grep @processing --grep-invert @errors
  if [ "$phase" != 1 ]; then
    compose --profile s3 up --wait minio
    compose --profile s3 run --build --rm s3-tests
    minio_id=$(compose --profile s3 ps -q minio)
    test -n "$(docker inspect -f '{{index .HostConfig.Tmpfs "/data"}}' "$minio_id")"
    test -z "$(docker inspect -f '{{range .Mounts}}{{if or (eq .Type "bind") (eq .Type "volume")}}persistent{{end}}{{end}}' "$minio_id")"
    test "$(docker inspect -f '{{len .HostConfig.PortBindings}}' "$minio_id")" = 0
    test "$(docker inspect -f '{{len .NetworkSettings.Networks}}' "$minio_id")" = 1
    storage_network=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.NetworkID}}{{end}}' "$minio_id")
    test "$(docker network inspect -f '{{.Internal}}' "$storage_network")" = true
    s3_ip=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$minio_id")
    for service in extractor fetch-egress; do
      compose exec -T -e S3_IP="$s3_ip" "$service" node --test test/container/s3-isolation.test.mjs
    done
  fi
  if [ "$phase" -ge 3 ]; then
    # The accumulated offline-reader scenario stopped both source listeners.
    compose restart fetch-source
    compose up --wait fetch-source
    # The fixture generates a new TLS certificate on each start. The gateway pins it at startup.
    compose restart fetch-egress
    compose up --wait fetch-egress
    compose --profile browser up --build -d extractor-browser
    browser_id=$(compose --profile browser ps -q extractor-browser)
    test "$(docker inspect -f '{{.HostConfig.NetworkMode}}' "$browser_id")" = none
    test "$(docker inspect -f '{{.HostConfig.ReadonlyRootfs}} {{.Config.User}} {{.HostConfig.Memory}} {{.HostConfig.PidsLimit}}' "$browser_id")" = 'true node 536870912 128'
    test "$(docker inspect -f '{{.HostConfig.NanoCpus}}' "$browser_id")" = 500000000
    test "$(docker inspect -f '{{.HostConfig.CapDrop}}' "$browser_id")" = '[ALL]'
    test "$(docker inspect -f '{{.HostConfig.Init}}' "$browser_id")" = true
    security=$(docker inspect -f '{{.HostConfig.SecurityOpt}}' "$browser_id")
    case "$security" in *no-new-privileges:true*) ;; *) exit 1 ;; esac
    case "$security" in *seccomp=*) ;; *) exit 1 ;; esac
    # Browser mounts contain only IPC sockets; gateway is read-only, render is writable.
    test "$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/run/readlater"}}{{.Type}} {{.RW}}{{end}}{{end}}' "$browser_id")" = 'volume false'
    test "$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/run/browser"}}{{.Type}} {{.RW}}{{end}}{{end}}' "$browser_id")" = 'volume true'
    test -z "$(docker inspect -f '{{range .Mounts}}{{if eq .Type "bind"}}bind{{end}}{{end}}' "$browser_id")"
    test "$(docker inspect -f '{{range .Mounts}}{{if eq .Type "volume"}}volume{{end}}{{end}}' "$browser_id")" = volumevolume
    test "$(docker inspect -f '{{len .HostConfig.PortBindings}}' "$browser_id")" = 0
    # fetch-egress has two networks; select the IP reachable by the loader.
    egress_ip=$(docker inspect -f "{{range .NetworkSettings.Networks}}{{if eq .NetworkID \"$network_id\"}}{{.IPAddress}}{{end}}{{end}}" "$(compose ps -q fetch-egress)")
    extractor_ip=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$extractor_id")
    AUDIT_API_IP="$api_ip"
    AUDIT_DB_IP="$db_ip"
    AUDIT_SOURCE_IP="$source_ip"
    export AUDIT_API_IP AUDIT_DB_IP AUDIT_SOURCE_IP
    # Separate test-only packet capture; application/browser capabilities stay unchanged.
    compose --profile browser up --build --wait network-audit
    source_hits=$(compose exec -T fetch-source node -e 'fetch("http://127.0.0.1:8082/stats").then(r=>r.json()).then(s=>console.log(s["/browser-denied"]??0))')
    compose exec -T -e APPLICATION_API_IP="$api_ip" -e APPLICATION_DB_IP="$db_ip" \
      -e SOURCE_IP="$source_ip" -e S3_IP="$s3_ip" -e EGRESS_IP="$egress_ip" -e EXTRACTOR_IP="$extractor_ip" \
      extractor-browser node --test --test-concurrency=1 test/container/browser.test.mjs
    test "$(compose exec -T fetch-source node -e 'fetch("http://127.0.0.1:8082/stats").then(r=>r.json()).then(s=>console.log(s["/browser-denied"]??0))')" = "$source_hits"
    compose exec -T extractor node --test test/container/javascript.test.mjs
    compose run --rm -e JAVASCRIPT_DEADLINE_TESTS=1 -e PROCESSING_SOURCE_ADMIN=http://fetch-source:8082 api-tests go test -tags integration -run '^TestJavascriptDeadline$' -count=1 -v ./integration
    compose exec -T network-audit node test/container/network-audit.mjs assert
    service_logs=$(compose --profile browser logs --no-log-prefix extractor fetch-egress extractor-browser)
    if printf '%s' "$service_logs" | grep -Eq 'https?://|secret=hidden|token=private|PRIVATE INTERNAL RESPONSE'; then
      echo 'Sensitive source details appeared in browser/gateway logs' >&2
      exit 1
    fi
  fi
fi
