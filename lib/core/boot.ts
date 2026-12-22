import {
  runBootChecks,
  secretProblem,
  type BootCheck,
} from "@kaperkunde/security"

import { getMigrationProblem, hasVectorExtension } from "@/lib/core/migrations"
import type { Db } from "@/lib/db"
import { DEV_AUTH_SECRET, DEV_SECRET_KEY, env, type Env } from "@/lib/env"

export function configChecks(config: Env): BootCheck[] {
  return [
    () =>
      secretProblem("KAIDO_AUTH_SECRET", config.KAIDO_AUTH_SECRET, {
        placeholders: [DEV_AUTH_SECRET],
      }),
    () =>
      config.KAIDO_SECRET_KEY === DEV_SECRET_KEY ||
      Buffer.from(config.KAIDO_SECRET_KEY, "base64").length !== 32
        ? "KAIDO_SECRET_KEY must be set to the base64 of 32 random bytes"
        : null,
    () => {
      const url = new URL(config.KAIDO_URL)
      return url.protocol === "https:" ||
        ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
        ? null
        : "KAIDO_URL must use https (MCP sign-in requires it)"
    },
    () =>
      config.KAIDO_EMBEDDINGS_PROVIDER === "fake"
        ? "KAIDO_EMBEDDINGS_PROVIDER=fake does not find duplicates"
        : null,
  ]
}

/** In production a problem refuses the start; elsewhere it warns. */
export async function checkBoot(db: Db): Promise<void> {
  // The fake provider is allowed in production test installs: warn only.
  const checks = configChecks(env())
  const fakeWarning = checks.pop()
  if (fakeWarning) {
    const problem = await fakeWarning()
    if (problem) console.warn(`[boot] ${problem}`)
  }
  await runBootChecks([
    ...checks,
    () => getMigrationProblem(db),
    async () =>
      (await hasVectorExtension(db))
        ? null
        : "the pgvector extension is not installed",
  ])
}
