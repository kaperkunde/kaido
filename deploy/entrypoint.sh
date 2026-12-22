#!/bin/sh
# A failed migration exits non-zero: the new container never serves, and the
# old one keeps doing so.
set -e

# Kaperkunde's own legal documents are not open source, so no image holds
# them: its install fetches them here. Without them the legal pages are
# missing; support stays up.
if [ "$KAIDO_LEGAL" = kaperkunde ]; then
  sh ./deploy/legal-docs.sh "$KAIDO_LEGAL_DOCS_VERSION" ||
    echo "legal documents not loaded: /legal pages will be missing" >&2
fi

./node_modules/.bin/prisma migrate deploy
exec ./node_modules/.bin/next start -p "${PORT:-3000}"
