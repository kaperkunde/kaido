#!/usr/bin/env bash
# pnpm screenshots [paths]: Kaido with demo data (test/demo.ts), its pages
# photographed at 390 and 1280 px into e2e/.artifacts/screenshots, which is
# emptied first. Without paths: the main ones. `pnpm screenshots /issues/2 "/issues?state=done"`
#
# Set DEMO_DATABASE_URL to an empty, migrated database of your own where
# local-db.sh cannot make one. It ignores DATABASE_URL.
set -euo pipefail
cd "$(dirname "$0")/.."

DATABASE_URL="${DEMO_DATABASE_URL:-$(bash scripts/local-db.sh kaido_demo)}"
export DATABASE_URL
export KAIDO_URL="http://localhost:${PORT:-3210}"
SCREENSHOT_PATHS="$(printf '%s\n' "$@")"
export SCREENSHOT_PATHS
# The browser that cloud containers have; elsewhere: playwright install chromium.
if [ -x /opt/pw-browsers/chromium ]; then
  export PLAYWRIGHT_CHROMIUM_EXECUTABLE="${PLAYWRIGHT_CHROMIUM_EXECUTABLE:-/opt/pw-browsers/chromium}"
fi
pnpm exec playwright test --config e2e/screenshots/playwright.config.ts
echo "Screenshots: e2e/.artifacts/screenshots"
