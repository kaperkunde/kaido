import { fail } from "@kaperkunde/next-kit"

import type { Fixer } from "@/lib/core/contracts/fixer"
import { overrides } from "@/lib/core/overrides"
import { env } from "@/lib/env"

import { claudeSessionsFixer } from "./claude-sessions"

/** Kept, so what a provider can do is not asked again with every call. */
let made: { url: string; token: string; fixer: Fixer } | null = null

/** Whether there is a fixer to talk to at all. */
export function fixerConfigured(): boolean {
  if (overrides.fixer) return true
  const { KAIDO_FIXER_MCP_URL, KAIDO_FIXER_MCP_TOKEN } = env()
  return Boolean(KAIDO_FIXER_MCP_URL && KAIDO_FIXER_MCP_TOKEN)
}

export function getFixer(): Fixer {
  if (overrides.fixer) return overrides.fixer
  const { KAIDO_FIXER_MCP_URL: url, KAIDO_FIXER_MCP_TOKEN: token } = env()
  if (url && token) {
    if (made?.url !== url || made.token !== token) {
      made = { url, token, fixer: claudeSessionsFixer({ url, token }) }
    }
    return made.fixer
  }
  const unconfigured = async () =>
    fail("UNAVAILABLE", "The fixer is not configured.")
  return {
    status: unconfigured,
    usage: unconfigured,
    loginStart: unconfigured,
    loginFinish: unconfigured,
    start: unconfigured,
    poll: unconfigured,
    send: unconfigured,
    decline: unconfigured,
    stop: unconfigured,
    archive: unconfigured,
    unarchive: unconfigured,
  }
}
