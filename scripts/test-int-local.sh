#!/usr/bin/env bash
# pnpm test:int:local [files]: the integration tests without a database of your
# own. For a throwaway Debian or Ubuntu container, as root: installs Postgres
# and pgvector where they are missing, starts the server, applies every
# migration to a new database kaido_test and runs `pnpm test:int` on it.
# It ignores DATABASE_URL, so it never touches another database.
set -euo pipefail
cd "$(dirname "$0")/.."

if [ "$(id -u)" != 0 ] || ! command -v apt-get >/dev/null; then
  echo "This needs root on Debian or Ubuntu. Elsewhere, migrate a Postgres" >&2
  echo "with pgvector, set DATABASE_URL and run: pnpm test:int" >&2
  exit 1
fi

install_packages() {
  export DEBIAN_FRONTEND=noninteractive
  # A package source that fails is no problem as long as the install works.
  apt-get update -qq || true
  apt-get install -y -qq "$@" >/dev/null
}

# "<version> <name> <port> <status>" of the newest server.
newest_cluster() {
  pg_lsclusters -h | sort -n | tail -n 1 | awk '{ print $1, $2, $3, $4 }'
}

command -v pg_lsclusters >/dev/null || install_packages postgresql
read -r version name port status <<<"$(newest_cluster)"
if [ -z "$version" ]; then
  echo "Postgres is installed but has no cluster: see pg_createcluster." >&2
  exit 1
fi

[ -e "/usr/share/postgresql/$version/extension/vector.control" ] ||
  install_packages "postgresql-$version-pgvector"

# Installing can have started it.
read -r version name port status <<<"$(newest_cluster)"
case "$status" in
  online*) ;;
  *) pg_ctlcluster "$version" "$name" start ;;
esac

# Only a superuser may create the extension, so it is there before the
# migrations, which run as an ordinary user.
as_postgres() {
  (cd / && runuser -u postgres -- psql -p "$port" -qX -v ON_ERROR_STOP=1 "$@")
}
as_postgres -d postgres <<'SQL'
SET client_min_messages = warning;
DROP DATABASE IF EXISTS kaido_test WITH (FORCE);
DROP ROLE IF EXISTS kaido_test;
CREATE ROLE kaido_test LOGIN PASSWORD 'kaido_test';
CREATE DATABASE kaido_test OWNER kaido_test;
SQL
as_postgres -d kaido_test -c "CREATE EXTENSION vector"

export DATABASE_URL="postgresql://kaido_test:kaido_test@localhost:$port/kaido_test"
pnpm db:migrate:deploy
pnpm test:int "$@"
