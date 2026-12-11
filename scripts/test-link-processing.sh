#!/bin/sh
set -eu

cd "$(dirname "$0")/.."
mode=${1:-test}
case "$mode" in
  test|record) ;;
  *) echo "Unknown mode: $mode" >&2; exit 1 ;;
esac
if [ "${PHASE:-1}" != 1 ]; then
  echo "Only the implemented part of phase 1 is supported" >&2
  exit 1
fi
if [ "$mode" = record ] && [ -z "${SPEC:-}" ]; then
  echo "Specify SPEC=<file.spec.ts>" >&2
  exit 1
fi

# Each invocation owns only its disposable stack; development services are untouched.
project="readlater-test-$$"
compose() {
  docker compose -p "$project" -f compose.test.yaml "$@"
}
cleanup() {
  compose down --remove-orphans
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
compose up --build --wait api web
address=$(compose port web 3000)
export PLAYWRIGHT_BASE_URL="http://$address"
if [ "$mode" = record ]; then
  pnpm --dir web test:e2e:record "$SPEC"
else
  compose run --build --rm api-tests
  pnpm --dir web test:e2e
fi
