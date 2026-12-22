import { describe, expect, it } from "vitest"

import { deliveryChoice, keptDelivery, landing } from "./delivery"

const repo = (over: Partial<Parameters<typeof landing>[0]> = {}) => ({
  strategy: "pr" as const,
  targetBranch: "dev",
  rulesChooseDelivery: true,
  ...over,
})

describe("what may be picked", () => {
  it("is nothing with the box off, for branch only, or without a branch", () => {
    expect(deliveryChoice(repo({ rulesChooseDelivery: false }))).toBeNull()
    expect(deliveryChoice(repo({ strategy: "branch_only" }))).toBeNull()
    expect(deliveryChoice(repo({ targetBranch: null }))).toBeNull()
    expect(deliveryChoice(repo())).toEqual({
      default: "pr",
      targetBranch: "dev",
    })
  })
})

describe("how a fix lands", () => {
  it.each([
    // strategy, box, branch, picked, lands
    ["pr", true, "dev", null, "pr"],
    ["pr", true, "dev", "pr", "pr"],
    ["pr", true, "dev", "merge_dev", "merge_dev"],
    ["pr", true, null, "merge_dev", "pr"],
    ["pr", false, "dev", "merge_dev", "pr"],
    ["merge_dev", true, "dev", null, "merge_dev"],
    ["merge_dev", true, "dev", "pr", "pr"],
    ["merge_dev", false, "dev", "pr", "pr"],
    ["merge_dev", false, "dev", "merge_dev", "merge_dev"],
    ["branch_only", true, "dev", "merge_dev", "branch_only"],
    ["branch_only", true, "dev", "pr", "branch_only"],
  ] as const)(
    "%s, box %s, branch %s, picked %s: %s",
    (strategy, rulesChooseDelivery, targetBranch, picked, expected) => {
      const settings = { strategy, rulesChooseDelivery, targetBranch }
      expect(landing(settings, picked)).toBe(expected)
    },
  )

  it("records nothing that has no effect", () => {
    expect(keptDelivery(repo({ strategy: "branch_only" }), "pr")).toBeNull()
    expect(
      keptDelivery(repo({ rulesChooseDelivery: false }), "merge_dev"),
    ).toBeNull()
  })
})
