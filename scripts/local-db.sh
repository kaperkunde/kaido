#!/usr/bin/env bash
# local-db.sh <name>: a new, migrated database for the scripts beside it, which
# prints nothing but its DATABASE_URL to stdout. For a throwaway Debian or
# Ubuntu container, as root: installs Postgres and pgvector where they are
# missing and starts the server. A database of that name is dropped first.
set -euo pipefail
cd "$(dirname "$0")/.."
name="$1"

if [ "$(id -u)" != 0 ] || ! command -v apt-get >/dev/null; then
  echo "This needs root on Debian or Ubuntu. Elsewhere, migrate a Postgres" >&2
  echo "with pgvector and run: DATABASE_URL=… pnpm test:int" >&2
  echo "or, where it is empty: DEMO_DATABASE_URL=… pnpm screenshots" >&2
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
read -r version cluster port status <<<"$(newest_cluster)"
if [ -z "$version" ]; then
  echo "Postgres is installed but has no cluster: see pg_createcluster." >&2
  exit 1
fi

[ -e "/usr/share/postgresql/$version/extension/vector.control" ] ||
  install_packages "postgresql-$version-pgvector"

# Installing can have started it.
read -r version cluster port status <<<"$(newest_cluster)"
case "$status" in
  online*) ;;
  *) pg_ctlcluster "$version" "$cluster" start ;;
esac

# Only a superuser may create the extension, so it is there before the
# migrations, which run as an ordinary user.
as_postgres() {
  (cd / && runuser -u postgres -- psql -p "$port" -qX -v ON_ERROR_STOP=1 "$@")
}
as_postgres -d postgres <<SQL
SET client_min_messages = warning;
DROP DATABASE IF EXISTS $name WITH (FORCE);
DROP ROLE IF EXISTS $name;
CREATE ROLE $name LOGIN PASSWORD '$name';
CREATE DATABASE $name OWNER $name;
SQL
as_postgres -d "$name" -c "CREATE EXTENSION vector"

export DATABASE_URL="postgresql://$name:$name@localhost:$port/$name"
pnpm db:migrate:deploy >&2
echo "$DATABASE_URL"
