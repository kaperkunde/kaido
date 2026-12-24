import { createHash } from "node:crypto"

/** What the vouched text is remembered as. */
export function textHash(text: string): string {
  return createHash("sha256").update(text).digest("hex")
}

/** A trusted text goes into the fixer's task whole, so a longer one is not. */
export const TRUSTED_TEXT_MAX = 8000
