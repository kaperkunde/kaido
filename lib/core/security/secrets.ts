import { createSecretBox, lastFour, redact } from "@kaperkunde/security"

import { env } from "@/lib/env"

export { lastFour, redact }

/** What a sealed value is for. A value sealed for one opens under no other. */
export type SecretLabel =
  | `app-webhook:${string}`
  | `forge-token:${string}`
  | `forge-webhook:${string}`
  | `fixer:${string}`
  | `pcp:${string}`
  | `github-app:${"client-secret" | "private-key" | "webhook-secret"}`

export function secretBox(label: SecretLabel) {
  return createSecretBox({
    keyVariable: "KAIDO_SECRET_KEY",
    label: `kaido:${label}`,
    env: { KAIDO_SECRET_KEY: env().KAIDO_SECRET_KEY },
  })
}
