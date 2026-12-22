import { createHash } from "node:crypto"

/** What the vouched text is remembered as. */
export function textHash(text: string): string {
  return createHash("sha256").update(text).digest("hex")
}
