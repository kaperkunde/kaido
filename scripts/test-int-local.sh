#!/usr/bin/env bash
# pnpm test:int:local [files]: the integration tests without a database of your
# own, on a new one that local-db.sh makes. It ignores DATABASE_URL, so it never
# touches another database.
set -euo pipefail
cd "$(dirname "$0")/.."

DATABASE_URL="$(bash scripts/local-db.sh kaido_test)"
export DATABASE_URL
pnpm test:int "$@"
