import type { TrustLevel } from "@/lib/generated/prisma/enums"

import { Pill, type Tone } from "./pill"

const TRUST: Record<TrustLevel, [string, Tone]> = {
  verified_email: ["Verified email", "success"],
  unverified_email: ["Unverified email", "warning"],
  anonymous: ["Anonymous", "neutral"],
  forge_account: ["Forge account", "primary"],
}

export function TrustChip({ trust }: { trust: TrustLevel }) {
  const [label, tone] = TRUST[trust]
  return <Pill tone={tone}>{label}</Pill>
}
