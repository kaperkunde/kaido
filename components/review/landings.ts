import type { DeliveryRepo } from "@/lib/core/fix/delivery"

/** How the fixes of each repository land, from what `get_fix_setup` returned. */
export const landingsOf = (
  setup: { ok: false } | { ok: true; repos: ({ id: string } & DeliveryRepo)[] },
): Record<string, DeliveryRepo> =>
  Object.fromEntries((setup.ok ? setup.repos : []).map((r) => [r.id, r]))
