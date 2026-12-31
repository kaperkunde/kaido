import { describe, expect, it } from "vitest"

import type { FixerFacts } from "./issue"
import { pullState, type PullFacts, type PullRunFacts } from "./pull"
import type { State } from "./types"

/** Every state and reason of a pull request, from what is stored. */

const at = (hour: number) => new Date(Date.UTC(2026, 0, 1, hour))

const RUN: PullRunFacts = {
  state: "running",
  worked: true,
  limited: false,
  limit: null,
  stopped: false,
  permission: false,
  stuck: false,
  blocked: false,
  waitsForIssue: null,
  turn: false,
  outside: false,
  machine: false,
  rests: false,
  since: at(5),
}

const PULL: PullFacts = {
  merged: false,
  closed: false,
  byPerson: false,
  held: null,
  run: null,
  fix: null,
  batch: null,
  needsYou: false,
  asksMerge: false,
  blocked: false,
  draft: null,
  testing: false,
  solves: null,
  looking: false,
  createdAt: at(1),
}

const fix = (state: State["state"], reason: State["reason"]): State => ({
  state,
  reason,
  owner: "fixer",
  next: "you",
  what: null,
  since: at(4),
})

type Case = [
  string,
  string,
  Partial<PullFacts>,
  Partial<PullRunFacts>?,
  Partial<FixerFacts>?,
]

const CASES: Case[] = [
  ["merged", "done merged", { merged: true, needsYou: true }],
  ["closed", "done closed", { closed: true }],
  ["held", "on_hold held Sam", { held: { by: "Sam", at: at(2) } }, {}],
  ["in line", "fixing in_line", {}, { state: "queued" }],
  [
    "no free place",
    "waiting fix_limit shop is at its limit of 2 at once",
    {},
    { state: "queued", limit: { repo: "shop", places: 2 } },
  ],
  [
    "stopped from starting",
    "waiting cannot_start",
    {},
    { state: "queued", stopped: true },
  ],
  ["starting", "fixing working", {}, { state: "starting" }],
  ["at work", "fixing working", {}, {}],
  [
    "a permission",
    "needs_you permission",
    {},
    { state: "blocked", permission: true },
  ],
  ["a session", "needs_you session", {}, { state: "blocked" }],
  ["merging", "fixing merging", {}, { state: "merging" }],
  ["checks", "fixing tests", {}, { state: "checking" }],
  ["checks before any run", "fixing tests", { testing: true }],
  ["a machine", "waiting machine", {}, { state: "checking", machine: true }],
  ["outside", "waiting outside", {}, { state: "checking", outside: true }],
  ["its turn", "fixing merge_turn", {}, { state: "checking", turn: true }],
  [
    "another issue",
    "waiting issue Shop #7",
    {},
    { state: "checking", waitsForIssue: "Shop #7" },
  ],
  ["stuck", "needs_you failed", {}, { state: "checking", stuck: true }],
  [
    "a merge that is blocked",
    "needs_you blocked_merge",
    {},
    { state: "checking", stuck: true, blocked: true },
  ],
  ["usage", "waiting usage", {}, { state: "queued", limited: true }],
  [
    "a paused fixer",
    "waiting fixer_paused Sam",
    {},
    { state: "queued" },
    { pause: { reason: "person", by: "Sam" } },
  ],
  [
    "no sign-in",
    "needs_you signed_out",
    {},
    { state: "queued" },
    { signedOut: true },
  ],
  ["a merge to press", "needs_you merge", { needsYou: true, asksMerge: true }],
  ["another question", "needs_you question", { needsYou: true }],
  [
    "a blocked merge",
    "needs_you blocked_merge",
    { needsYou: true, blocked: true },
  ],
  [
    "tests with others",
    "fixing tests PR 45",
    { batch: { id: "b1", queued: false, others: [45] }, needsYou: true },
  ],
  [
    "tests that no machine has",
    "waiting machine",
    { batch: { id: "b1", queued: true, others: [45] }, needsYou: true },
  ],
  [
    "a draft that its author works on",
    "waiting author",
    { draft: { by: "author", what: null } },
  ],
  [
    "a draft after something else",
    "waiting dependency #4",
    { draft: { by: "dependency", what: "#4" } },
  ],
  [
    "a draft for no known reason",
    "waiting draft",
    { draft: { by: "unknown", what: null } },
  ],
  ["being read", "triage reading", { looking: true }],
  ["what the fixer takes up", "fixing in_line", { solves: "now" }],
  ["left to its bot", "waiting update_bot", { solves: "update_bot" }],
  ["left to its author", "waiting author", { solves: "author" }],
  [
    "after another one",
    "waiting pull_request PR 4",
    { solves: "pull_request", after: "PR 4" },
  ],
  ["no runs left today", "waiting day_limit", { solves: "day_limit" }],
  ["too young", "waiting update_age", {}, { state: "checking", rests: true }],
  ["nothing yet", "waiting forge", {}],
  [
    "its fix at work",
    "fixing working",
    { fix: fix("fixing", "working"), needsYou: true },
  ],
  [
    "a merge that waits for its fix",
    "fixing tests",
    { fix: fix("fixing", "tests") },
    { state: "checking", stuck: true },
  ],
  [
    "a finished run and a merge to press",
    "needs_you merge",
    { fix: fix("needs_you", "merge"), needsYou: true, asksMerge: true },
    { state: "passed" },
  ],
]

describe("the state of a pull request", () => {
  it.each(CASES)("%s: %s", (_, expected, pull, run, fixer) => {
    const { state, reason, what } = pullState(
      { ...PULL, ...pull, run: run ? { ...RUN, ...run } : null },
      { pause: null, signedOut: false, ...fixer },
    )
    expect([state, reason, ...(what ? [what] : [])].join(" ")).toBe(expected)
  })

  it("is triage's only where a person opened it and no fixer worked on it", () => {
    const owner = (pull: Partial<PullFacts>) =>
      pullState({ ...PULL, ...pull }, { pause: null, signedOut: false }).owner
    const byPerson = true
    const unworked = { ...RUN, worked: false }
    expect(owner({})).toBe("fixer")
    expect(owner({ byPerson })).toBe("triage")
    expect(owner({ byPerson, run: { ...unworked, state: "checking" } })).toBe(
      "triage",
    )
    expect(owner({ byPerson, run: { ...unworked, state: "queued" } })).toBe(
      "fixer",
    )
    expect(owner({ byPerson, run: { ...RUN, state: "passed" } })).toBe("fixer")
    expect(owner({ fix: fix("needs_you", "merge") })).toBe("fixer")
  })
})
