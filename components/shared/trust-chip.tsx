import type { ForgeProvider, TrustLevel } from "@/lib/generated/prisma/enums"

import { Pill, type Tone } from "./pill"

const TRUST: Record<TrustLevel, [string, Tone]> = {
  verified_email: ["Verified email", "success"],
  unverified_email: ["Unverified email", "warning"],
  anonymous: ["Anonymous", "neutral"],
  forge_account: ["GitHub or Forgejo account", "primary"],
}

export function TrustChip({
  trust,
  provider,
}: {
  trust: TrustLevel
  /** Names a repository account after its host, where that is known. */
  provider?: ForgeProvider
}) {
  const [neutral, tone] = TRUST[trust]
  const label =
    trust === "forge_account" && provider
      ? `${provider === "forgejo" ? "Forgejo" : "GitHub"} account`
      : neutral
  return <Pill tone={tone}>{label}</Pill>
}
