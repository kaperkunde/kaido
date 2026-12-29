import type { EmbeddingsProvider } from "@/lib/core/contracts/embeddings"
import type { Fixer } from "@/lib/core/contracts/fixer"
import type { ForgeAdapter } from "@/lib/core/contracts/forge"
import type { MailMessage } from "@/lib/core/contracts/seams"

/**
 * Stand-ins for what reaches outside, set by tests (and by test/fakes). The
 * getters of those things look here first: keep that line when you replace a
 * getter's body.
 */
export type Overrides = {
  embeddings?: EmbeddingsProvider
  fixer?: Fixer
  /** Those connected in the settings, by their id. */
  fixers?: Record<string, Fixer>
  forge?: ForgeAdapter
  mail?: (message: MailMessage) => Promise<void>
  /** What answers for the connected PCP (`pcp/connection.ts`). */
  pcp?: typeof fetch
  /** What answers for the npm registry (`repos/npm.ts`). */
  npm?: typeof fetch
  /** When this Kaido began to run (`fix/findings.ts`). */
  startedAt?: Date
}

const key = Symbol.for("kaido.overrides")
const holder = globalThis as unknown as { [key]?: Overrides }

export const overrides: Overrides = (holder[key] ??= {})

export function resetOverrides(): void {
  for (const name of Object.keys(overrides)) {
    delete overrides[name as keyof Overrides]
  }
}
