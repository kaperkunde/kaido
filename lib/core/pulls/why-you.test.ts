import { expect, it } from "vitest"

import { paths } from "@/lib/core/urls"
import { SETUP, WORKFLOW_JUDGE } from "@/lib/strings/fix"
import { CLOSE, PULL_RULE, PULL_RUN } from "@/lib/strings/pulls"
import { WHY_ISSUE, WHY_PULL } from "@/lib/strings/why-you"

import { whyPull, type WhyFacts } from "./why-you"

const repo: WhyFacts["repo"] = {
  id: "repo-1",
  strategy: "merge_dev",
  targetBranch: "dev",
  rulesChooseDelivery: false,
  fixingEnabled: true,
  mergeWorkflows: true,
  judgeWorkflows: true,
}
const setup = paths.fixSetup(repo.id)
const fix: NonNullable<WhyFacts["fix"]> = {
  state: "pr_open",
  strategy: "pr",
  deliveryByRules: false,
  outcome: null,
  protectedFiles: [],
}

/** Somebody's own, green, and a merge is asked for. */
const said = (over: Partial<WhyFacts> = {}) =>
  whyPull({
    repo,
    care: true,
    judges: true,
    github: true,
    at: { state: "needs_you", reason: "ready" } as unknown as WhyFacts["at"],
    action: "merge",
    block: null,
    stuck: null,
    blockedOn: null,
    fix: null,
    touched: null,
    asked: false,
    step: false,
    red: false,
    ownBranch: true,
    shared: false,
    dropped: false,
    close: null,
    left: null,
    tried: false,
    dayOver: false,
    ...over,
  })

const at = (reason: string) =>
  ({ state: "needs_you", reason }) as unknown as WhyFacts["at"]

it("names the setting that leaves merges to a person", () => {
  const left = { ...repo, strategy: "pr" as const }
  expect(said({ repo: left, fix })).toEqual({
    text: WHY_PULL.repo,
    setting: { name: SETUP.strategy, href: setup },
  })
  expect(said({ repo: { ...left, rulesChooseDelivery: true }, fix }).text).toBe(
    WHY_PULL.repoOrRules,
  )
  // The rules or a person chose it for this fix alone.
  expect(said({ fix: { ...fix, deliveryByRules: true } }).text).toBe(
    WHY_PULL.rules,
  )
  expect(said({ fix }).text).toBe(WHY_PULL.asPull)
})

it("says which rule keeps the fixer from one that is not its own", () => {
  const settings = paths.settings("fixer")
  expect(said({ judges: false })).toEqual({
    text: WHY_PULL.mayNotMerge,
    setting: { name: PULL_RULE.judge, href: settings },
  })
  expect(said({ care: false }).setting).toEqual({
    name: PULL_RULE.on,
    href: settings,
  })
  expect(said({ repo: { ...repo, fixingEnabled: false } }).setting).toEqual({
    name: SETUP.on,
    href: setup,
  })
  expect(said().text).toBe(WHY_PULL.notJudged)
  expect(said({ left: "It changes how prices are shown." }).text).toBe(
    "It changes how prices are shown.",
  )
})

it("says why nobody fixes one that fails", () => {
  const red = { action: "fix", red: true } as const
  expect(said({ ...red, ownBranch: false }).text).toBe(WHY_PULL.fork)
  expect(said({ ...red, shared: true }).text).toBe(WHY_PULL.shared)
  expect(said({ ...red, tried: true }).text).toBe(WHY_PULL.tried)
  expect(said({ ...red, dayOver: true }).setting?.name).toBe(
    PULL_RULE.scheduledLimit,
  )
  expect(said(red).text).toBe(WHY_PULL.schedule)
})

it("says what a run ended with", () => {
  const outcome = "CI failed twice in a row for the same reason."
  expect(
    said({
      action: "fix",
      red: true,
      fix: { ...fix, state: "pr_for_human", outcome: `${outcome} More.` },
    }).text,
  ).toBe(outcome)
  const stuck = { code: "code" } as unknown as WhyFacts["stuck"]
  expect(said({ stuck, blockedOn: PULL_RUN.sameTwice("lint") }).text).toBe(
    WHY_PULL.sameTwice,
  )
  expect(said({ stuck, blockedOn: "Something of a session" }).text).toBe(
    WHY_PULL.stuck,
  )
})

it("says what is protected, or what in a workflow", () => {
  const touched = { protectedFiles: ["infra/a.tf"], protectedWhy: null }
  expect(said({ touched })).toEqual({
    text: WHY_PULL.protected,
    setting: { name: SETUP.paths, href: setup },
  })
  const workflow = { ...touched, protectedFiles: [".github/workflows/ci.yml"] }
  expect(
    said({ touched: workflow, repo: { ...repo, judgeWorkflows: false } })
      .setting,
  ).toEqual({ name: SETUP.judgeWorkflows, href: setup })
  expect(
    said({
      touched: {
        ...workflow,
        protectedWhy: WORKFLOW_JUDGE.asks(WORKFLOW_JUDGE.secrets),
      },
    }).text,
  ).toBe("It changes something about secrets, tokens or passwords.")
})

it("says why it does not close one", () => {
  const close = { action: "close_pull_request" } as const
  expect(said({ ...close, dropped: true }).text).toBe(WHY_PULL.dropped)
  expect(said(close).text).toBe(WHY_PULL.opinionClose)
  expect(said({ ...close, close: { left: CLOSE.kept } }).text).toBe(CLOSE.kept)
  // Not in words that are not Kaido's.
  expect(said({ ...close, close: { left: "GitHub said no" } }).text).toBe(
    WHY_PULL.notSure,
  )
})

it("says who asks where that is not Kaido, and what GitHub refuses", () => {
  expect(said({ at: at("permission") }).text).toBe(WHY_ISSUE.permission)
  expect(said({ github: false }).text).toBe(WHY_PULL.forge)
  const block = (code: string) =>
    said({ action: null, block: { code } as unknown as WhyFacts["block"] })
  expect(block("permission").text).toBe(WHY_PULL.permission)
  expect(block("switched_off").setting).toEqual({
    name: SETUP.mergeWorkflows,
    href: paths.workflowSwitch(repo.id),
  })
})
