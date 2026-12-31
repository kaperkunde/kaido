import { createHash, randomBytes } from "node:crypto"

/** API keys and admin tokens: shown once, stored as a hash and a prefix. */

export const API_KEY_PREFIX = "kd_live_"
export const OUTAGE_KEY_PREFIX = "kd_outage_"
export const ASK_KEY_PREFIX = "kd_ask_"
/** Works once (`lib/core/fix/run-key.ts`). */
export const CODE_PREFIX = "kd_code_"
/** Reads what a triage session may look up (`lib/core/review/docs.ts`). */
export const TRIAGE_READ_PREFIX = "kd_triage_"
export const TOOL_KEY_PREFIX = "kd_tools_"
export const ADMIN_TOKEN_PREFIX = "kd_admin_"

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex")
}

export function newToken(prefix: string): {
  token: string
  hash: string
  prefix: string
} {
  const token = `${prefix}${randomBytes(24).toString("base64url")}`
  return {
    token,
    hash: hashToken(token),
    prefix: token.slice(0, prefix.length + 4),
  }
}
