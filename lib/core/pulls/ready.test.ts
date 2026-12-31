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
  description: null,
  base: "main",
  head: "topic",
  ownBranch: true,
  headSha: "a",
  headByPerson: true,
  labels: [],
  checks: "passed",
  pending: [],
  failed: [],
  cancelled: [],
  ran: ["test"],
  review: null,
  rules: null,
  conflicts: false,
  conflictsSince: null,
  headSince: null,
  createdAt: now.toISOString(),
  databases: null,
  ciFiles: null,
  files: null,
  bumps: null,
  releases: null,
  missingFrom: null,
  inMain: false,
  closed: false,
}
const run: NonNullable<Around["run"]> = {
  state: "checking",
  merge: true,
  acceptNoChecks: false,
  checkingAt: now,
  startSha: "a",
  headSha: "a",
  title: "Change",
  missingChecks: [],
  blockedOn: null,
  closeWhy: null,
  awaits: { head: "a", names: [] },
  outsideAt: null,
  outsideNote: null,
  waitingForIssueId: null,
  protectedFiles: [],
}
const fix = (
  state: NonNullable<Around["fixRun"]>["state"],
  merges = false,
) => ({ number: 28, state, merges })
const stands = (change: Partial<StoredPull>, around: Partial<Around> = {}) =>
  standing(
    { ...pull, ...change },
    {
      fixRun: null,
      needsPerson: false,
      hold: null,
      advice: null,
      block: null,
      requiredChecks: [],
      care: false,
      run: undefined,
      now,
      ...around,
    },
  )
const waits = (...given: Parameters<typeof stands>) => stands(...given).waitsFor

describe("whether a pull request is ready to merge", () => {
  it("has cancelled checks run again, by itself where the rule may", () => {
    const cancelled = { checks: "cancelled" as const, cancelled: ["e2e"] }
    expect(stands(cancelled, { care: true })).toEqual({
      waitsFor: "Cancelled before they were done: e2e. Kaido runs them again.",
      needsYou: false,
    })
    const press = {
      waitsFor:
        "Cancelled before they were done: e2e. Press Merge and Kaido runs them again.",
      needsYou: true,
    }
    expect(stands(cancelled)).toEqual(press)
    expect(stands({ ...cancelled, ownBranch: false }, { care: true })).toEqual(
      press,
    )
    // It tried at this commit, and they did not run to the end.
    const over = { ...run, merge: false, state: "stopped" as const }
    expect(stands(cancelled, { care: true, run: over })).toEqual(press)
    // Asked for already: no fixer.
    expect(stands(cancelled, { run })).toEqual({
      waitsFor: "Merges once these have passed: e2e",
      needsYou: false,
    })
  })

  it("is judged by the rule before a person is asked, after the opinion", () => {
    const behind = { rules: "behind" as const }
    for (const change of [{}, behind]) {
      expect(stands(change, { judges: true })).toEqual({
        waitsFor: "The fixer judges it by the rule, without you",
        needsYou: false,
        judges: true,
      })
      expect(stands(change, { judges: true, advice: "looking" })).toEqual({
        waitsFor: "Being looked at",
        needsYou: false,
      })
    }
    const hold = "Add the key."
    expect(stands({}, { judges: true, hold })).toEqual({
      waitsFor: hold,
      needsYou: true,
    })
  })

  it("waits for Kaido's opinion, which can want something put right", () => {
    expect(stands({}, { advice: "looking" })).toEqual({
      waitsFor: "Being looked at",
      needsYou: false,
    })
    expect(stands({}, { advice: "fix" })).toMatchObject({ needsYou: true })
    expect(waits({}, { advice: "fix" })).toContain("put right first")
    // What a person has to do anyway is not hidden behind it.
    expect(stands({ review: "required" }, { advice: "looking" })).toMatchObject(
      {
        needsYou: true,
      },
    )
  })

  it("needs nobody while its checks are queued", () => {
    const queued = { ...fix("waiting_ci", true), queued: true }
    expect(stands({ checks: "running" }, { fixRun: queued })).toEqual({
      waitsFor: "Its tests wait for a free machine. Then it merges.",
      needsYou: false,
    })
    const awaits = { head: "a", names: [], queued: true }
    expect(
      waits({ checks: "running" }, { run: { ...run, merge: false, awaits } }),
    ).toBe("Its tests wait for a free machine.")
    // What was seen of another commit says nothing about this one.
    expect(
      waits(
        { checks: "running" },
        { run: { ...run, awaits: { ...awaits, head: "b" } } },
      ),
    ).toBe("Merges once its checks have passed")
  })

  it("is ready when it is green and nothing holds it", () => {
    expect(waits({})).toBeNull()
    expect(waits({}, { run: { ...run, state: "passed" } })).toBeNull()
    // Not all of its checks are known, so none is called missing.
    expect(waits({ ran: null }, { requiredChecks: ["e2e"] })).toBeNull()
  })

  it.each<[string, Partial<StoredPull>, Partial<Around>?]>([
    ["draft", { draft: true }],
    [
      "Renovate dropped this update",
      { author: "renovate", isBot: true, title: "Update ws - abandoned" },
    ],
    [
      "says that it can be closed",
      { conflicts: true },
      { run: { ...run, state: "stopped", closeWhy: "main has it." } },
    ],
    [
      "Waits for its conflicts",
      { conflicts: true },
      {
        run: {
          ...run,
          state: "stopped",
          headSha: "b",
          closeWhy: "main has it.",
        },
      },
    ],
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
    ["the fixer", {}, { fixRun: fix("waiting_ci") }],
    ["needs an answer", {}, { fixRun: fix("paused") }],
    ["needs an answer", {}, { fixRun: fix("blocked") }],
    [
      "Merges by itself once the checks are in",
      { checks: "running" },
      { fixRun: fix("waiting_ci", true) },
    ],
    [
      "The fixer works on it. Then it merges by itself.",
      {},
      { fixRun: fix("session_running", true) },
    ],
    [
      "Fix run #28 works on it first. Then it merges.",
      {},
      { run, fixRun: fix("session_running") },
    ],
    [
      "The fixer works on it first",
      { checks: "failed", failed: ["test"] },
      { run },
    ],
    ["Waits for you", {}, { run: { ...run, blockedOn: "No runner." } }],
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
    // One that only a look at the repository's other commits tells of, and
    // before that look.
    const missing = { head: "a", names: ["build"] }
    expect(waits({}, { run: { ...run, awaits: missing } })).toBe(
      "Merges once these have passed: build",
    )
    expect(
      waits({ ran: ["build"] }, { run: { ...run, awaits: missing } }),
    ).toBe("Checks passed. Merges in 2 minutes unless another one starts.")
    for (const awaits of [null, { head: "older", names: [] }]) {
      expect(waits({}, { run: { ...run, awaits } })).toBe(
        "Merges once its checks have passed",
      )
    }
    expect(waits({ conflicts: null }, { run })).toContain("look at conflicts")
    // They accepted that for another commit than the fixer's, or a required
    // check is still to come.
    expect(waits(none, { run: { ...accepted, startSha: "b" } })).toBe(
      "Merges once its checks have passed",
    )
    expect(waits(none, { run: accepted, requiredChecks: ["test"] })).toBe(
      "Merges once these have passed: test",
    )
    expect(waits({}, { run: { ...run, state: "queued" } })).toContain("fixer")
    const outside = { ...run, outsideAt: now, outsideNote: "No free machine." }
    const red: Partial<StoredPull> = { checks: "failed", failed: ["test"] }
    expect(waits(red, { run: outside })).toBe(
      "Merges once its checks have passed. Waits for checks: No free machine.",
    )
    expect(waits(red, { run: { ...outside, merge: false } })).toBe(
      "Waits for checks: No free machine.",
    )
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
    ["handed over by Kaido", {}, { needsPerson: true }],
    ["blocked by GitHub", { rules: "blocked" }],
    ["a step that comes first", { checks: "running" }, { hold: "Move data." }],
    ["a question of the fixer", {}, { run: { ...run, state: "blocked" } }],
    ["a question of the fix run", {}, { fixRun: fix("blocked") }],
    ["a fix run that waits for an answer", {}, { fixRun: fix("paused") }],
    [
      "a question of the fix run after Merge was pressed",
      {},
      { run, fixRun: fix("paused") },
    ],
    [
      "a merge only you can get on",
      {},
      { run: { ...run, blockedOn: "No runner." } },
    ],
    [
      "one that can be closed",
      { checks: "running" },
      { run: { ...run, state: "stopped", closeWhy: "main has it." } },
    ],
    [
      "an update Renovate dropped",
      { author: "renovate", isBot: true, title: "Update ws - abandoned" },
    ],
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
    ["a fix run at work", { checks: "failed" }, { fixRun: fix("waiting_ci") }],
    ["a fix run about to go on", {}, { fixRun: fix("queued") }],
    ["a fix run that merges it", {}, { fixRun: fix("waiting_ci", true) }],
    [
      "checks that fail for a reason outside the code",
      { checks: "failed" },
      { run: { ...run, outsideAt: now } },
    ],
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
