import { Checkbox } from "@kaperkunde/ui/input"

import type { TrustLevel } from "@/lib/generated/prisma/enums"
import { trustStrings } from "@/lib/strings/admin"

const LEVELS = ["verified_email", "unverified_email", "anonymous"] as const

/** Checkboxes named `trust`. Read them with `readTrust`. */
export function TrustFields({ accepted }: { accepted: TrustLevel[] }) {
  return (
    <fieldset className="flex flex-col gap-1">
      {LEVELS.map((level) => {
        const [label, description] = trustStrings.levels[level]
        return (
          <label
            key={level}
            className="flex min-h-11 cursor-pointer items-start gap-3 py-1.5"
          >
            <Checkbox
              name="trust"
              value={level}
              defaultChecked={accepted.includes(level)}
              className="mt-0.5 size-5"
            />
            <span className="flex flex-col">
              <span className="font-semibold">{label}</span>
              <span className="text-muted-foreground text-xs">
                {description}
              </span>
            </span>
          </label>
        )
      })}
      {/* Forge accounts are not asked about here; keep what is stored. */}
      {accepted.includes("forge_account") && (
        <input type="hidden" name="trust" value="forge_account" />
      )}
    </fieldset>
  )
}

export const readTrust = (form: FormData) =>
  form.getAll("trust").map(String) as TrustLevel[]
