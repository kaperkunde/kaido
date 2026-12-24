import { createHash } from "node:crypto"

/** A trusted text goes to the fixer whole, so a longer one is not trusted. */
export const TRUSTED_TEXT_MAX = 8000

/** What the vouched text is remembered as. */
export function textHash(text: string): string {
  return createHash("sha256").update(text).digest("hex")
}
