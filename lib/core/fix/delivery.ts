import type { Delivery } from "@/lib/core/contracts/verdict"
import type { FixStrategy } from "@/lib/generated/prisma/enums"

/**
 * How a fix lands: the repository's strategy, or, where the owner ticked "Let
 * the rules choose", what a verdict picked. Risk goes branch_only, pr,
 * merge_dev, and nothing here ever answers with more than was picked. `pr` is
 * therefore always kept; `merge_dev` only while the repository still allows it.
 */

export type DeliveryRepo = {
  strategy: FixStrategy
  targetBranch: string | null
  rulesChooseDelivery: boolean
}

export type DeliveryChoice = { default: Delivery; targetBranch: string }

/** What may be picked for a repository, or null where nothing may. */
export function deliveryChoice(repo: DeliveryRepo): DeliveryChoice | null {
  if (!repo.rulesChooseDelivery || repo.strategy === "branch_only") return null
  // Without a branch to merge into, a pull request is all there is.
  if (!repo.targetBranch) return null
  return { default: repo.strategy, targetBranch: repo.targetBranch }
}

/** The pick worth recording on a verdict, or null when it has no effect. */
export function keptDelivery(
  repo: DeliveryRepo,
  picked: Delivery | null | undefined,
): Delivery | null {
  if (!picked || repo.strategy === "branch_only") return null
  if (picked === "pr") return "pr"
  return deliveryChoice(repo) ? "merge_dev" : null
}

/** The strategy a run gets. */
export function landing(
  repo: DeliveryRepo,
  picked: Delivery | null | undefined,
): FixStrategy {
  return keptDelivery(repo, picked) ?? repo.strategy
}
