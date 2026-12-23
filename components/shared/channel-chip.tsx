import type { Channel, ForgeProvider } from "@/lib/generated/prisma/enums"

import { Pill } from "./pill"

export function ChannelChip({
  channel,
  provider = "github",
}: {
  channel: Channel
  provider?: ForgeProvider
}) {
  const label =
    channel === "api"
      ? "API"
      : channel === "portal"
        ? "portal"
        : channel === "admin"
          ? "admin"
          : channel === "monitor"
            ? "outage"
            : provider === "forgejo"
              ? "Forgejo"
              : "GitHub"
  return <Pill>{label}</Pill>
}
