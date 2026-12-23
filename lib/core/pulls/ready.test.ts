import { describe, expect, it } from "vitest"

import { standing, type Around } from "./ready"
import type { StoredPull } from "./snapshot"

const now = new Date("2026-12-10T12:00:00Z")
const ago = (seconds: number) => new Date(now.getTime() - seconds * 1000)

const pull: StoredPull = {
  number: 1,
  title: "Change",
  author: "sam",
  isBot: false,
  draft: false,
  base: "main",
  head: "topic",
  ownBranch: true,
  headSha: "a",
  labels: [],
  checks: "passed",
  pending: [],
  failed: [],
  ran: ["test"],
  review: null,
  rules: null,
  conflicts: false,
  createdAt: now.toISOString(),
}
const run: NonNullable<Around["run"]> = {
  state: "checking",
  merge: true,
  acceptNoChecks: false,
  checkingAt: now,
  startSha: "a",
  headSha: "a",
  missingChecks: [],
}
const stands = (change: Partial<StoredPull>, around: Partial<Around> = {}) =>
  standing(
    { ...pull, ...change },
    {
      fix: undefined,
      needsPerson: false,
      requiredChecks: [],
      run: undefined,
      now,
      ...around,
    },
  )
const waits = (...given: Parameters<typeof stands>) => stands(...given).waitsFor

describe("whether a pull request is ready to merge", () => {
  it("is ready when it is green and nothing holds it", () => {
    expect(waits({})).toBeNull()
    expect(waits({}, { run: { ...run, state: "passed" } })).toBeNull()
    // Not all of its checks are known, so none is called missing.
    expect(waits({ ran: null }, { requiredChecks: ["e2e"] })).toBeNull()
  })

  it.each<[string, Partial<StoredPull>, Partial<Around>?]>([
    ["draft", { draft: true }],
    ["conflicts with main", { conflicts: true }],
    ["look at conflicts", { conflicts: null }],
    ["a fix: test", { checks: "failed", failed: ["test"] }],
    [
      "Waits for a, b, c and 1 more",
      { checks: "running", pending: ["a", "b", "c", "d"] },
    ],
    ["old enough", { checks: "held", pending: ["renovate/stability-days"] }],
    ["could not be read", { checks: "unknown" }],
    ["you decide", { checks: "none", ran: [] }],
    ["did not run: e2e", {}, { requiredChecks: ["test", "e2e"] }],
    [
      "did not run: lint",
      {},
      { run: { ...run, state: "stopped", missingChecks: ["lint"] } },
    ],
    ["for a review", { review: "required", rules: "blocked" }],
    ["changes a review asks for", { review: "changes" }],
    ["you to look", {}, { needsPerson: true }],
    ["GitHub blocks it", { rules: "blocked" }],
    ["newest changes", { rules: "behind" }],
    ["the fixer", {}, { fix: "session_running" }],
    ["needs an answer", {}, { fix: "blocked" }],
    ["the fixer", {}, { run: { ...run, merge: false, state: "running" } }],
    ["needs an answer", {}, { run: { ...run, state: "blocked" } }],
  ])("says: %s", (words, change, around) => {
    expect(waits(change, around)).toContain(words)
  })

  it("says what a merge that was pressed waits for", () => {
    const none: Partial<StoredPull> = { checks: "none", ran: [] }
    const accepted = { ...run, acceptNoChecks: true }
    expect(waits(none, { run: accepted })).toBe(
      "No checks so far. Merges in 2 minutes unless one starts.",
    )
    expect(waits(none, { run: { ...accepted, checkingAt: ago(70) } })).toBe(
      "No checks so far. Merges within a minute or so unless one starts.",
    )
    expect(waits({}, { run })).toBe(
      "Checks passed. Merges in 2 minutes unless another one starts.",
    )
    expect(waits({ checks: "running", pending: ["test"] }, { run })).toBe(
      "Merges once these have passed: test",
    )
    // They accepted that for another commit than the fixer's, or a required
    // check is still to come.
    expect(waits(none, { run: { ...accepted, startSha: "b" } })).toBe(
      "Merges once its checks have passed",
    )
    expect(waits(none, { run: accepted, requiredChecks: ["test"] })).toBe(
      "Merges once these have passed: test",
    )
    expect(waits({}, { run: { ...run, state: "queued" } })).toContain("fixer")
    expect(waits({}, { run: { ...run, state: "merging" } })).toContain(
      "being merged",
    )
  })
})

describe("whether it is your move", () => {
  it.each<[string, Partial<StoredPull>, Partial<Around>?]>([
    ["ready to merge", {}],
    ["conflicts", { conflicts: true }],
    ["failed checks nobody works on", { checks: "failed" }],
    ["no checks", { checks: "none", ran: [] }],
    ["a required check that did not run", {}, { requiredChecks: ["e2e"] }],
    ["a review", { review: "required" }],
    ["handed over by Kaido", {}, { needsPerson: true, fix: "pr_for_human" }],
    ["blocked by GitHub", { rules: "blocked" }],
    ["a question of the fixer", {}, { run: { ...run, state: "blocked" } }],
    ["a question of the fix run", {}, { fix: "blocked" }],
    [
      "the fixer gave up",
      { checks: "failed" },
      { run: { ...run, state: "stopped" } },
    ],
  ])("is: %s", (_, change, around) => {
    expect(stands(change, around).needsYou).toBe(true)
  })

  it.each<[string, Partial<StoredPull>, Partial<Around>?]>([
    ["a draft", { draft: true }],
    ["running checks", { checks: "running" }],
    ["Renovate's waiting time", { checks: "held" }],
    ["checks to be read again", { checks: "unknown" }],
    ["conflicts not known yet", { conflicts: null }],
    ["a fix run at work", { checks: "failed" }, { fix: "waiting_ci" }],
    ["a fix run about to go on", {}, { fix: "queued" }],
    [
      "the fixer at work",
      { checks: "failed" },
      { run: { ...run, merge: false, state: "queued" } },
    ],
    ["a merge that was pressed", {}, { run }],
    ["a merge under way", {}, { run: { ...run, state: "merging" } }],
  ])("is not: %s", (_, change, around) => {
    expect(stands(change, around).needsYou).toBe(false)
  })
})
