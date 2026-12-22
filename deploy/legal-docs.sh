#!/bin/sh
# Puts one exact version of @kaperkunde/legal-docs in node_modules.
#   sh deploy/legal-docs.sh 1.2.3
set -eu

version=${1:-}
if ! printf '%s' "$version" | grep -Eqx '[0-9]+\.[0-9]+\.[0-9]+'; then
  echo "KAIDO_LEGAL_DOCS_VERSION has to be an exact version" >&2
  exit 1
fi

target=node_modules/@kaperkunde/legal-docs
if [ -f "$target/package.json" ] &&
  grep -q "\"version\": \"$version\"" "$target/package.json"; then
  exit 0
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
timeout 60 npm pack "@kaperkunde/legal-docs@$version" \
  --silent --no-update-notifier --pack-destination "$work" >/dev/null
tar -xzf "$work"/*.tgz -C "$work"
mkdir -p node_modules/@kaperkunde
rm -rf "$target"
cp -R "$work/package" "$target"
