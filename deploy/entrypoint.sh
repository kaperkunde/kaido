#!/bin/sh
# A failed migration exits non-zero: the new container never serves, and the
# old one keeps doing so.
set -e

./node_modules/.bin/prisma migrate deploy
exec ./node_modules/.bin/next start -p "${PORT:-3000}"
