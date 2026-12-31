import { describe, expect, it } from "vitest"

import { CI } from "@/lib/core/fix/states"
import { REASON, STATE } from "@/lib/strings/state"

import {
  issueState,
  stateView,
  type FixerFacts,
  type IssueFacts,
  type RunFacts,
} from "./issue"
import { REASONS, STATES } from "./types"

/** Every state and reason of an issue, from what is stored. */

const at = (hour: number) => new Date(Date.UTC(2026, 0, 1, hour))

const FIXER: FixerFacts = { pause: null, signedOut: false }

const RUN: RunFacts = {
  state: "session_running",
  ciState: null,
  started: true,
  limited: false,
  limit: null,
  stopped: false,
  permission: false,
  accessAsks: false,
  toolAsks: false,
  waitsForTools: false,
  waitsForIssue: null,
  waitsForRelease: false,
  waitsForPackage: null,
  waitsForPull: null,
  answerHeld: false,
  fixingOn: true,
  repo: "shop",
  batch: null,
  createdAt: at(4),
  since: at(5),
}

const ISSUE: IssueFacts = {
  status: "new",
  closeReason: null,
  duplicateOf: null,
  appUndecided: false,
  appRouting: false,
  fixerSince: null,
  heldAt: null,
  heldByName: null,
  lastReviewedAt: null,
  answeredAt: null,
  createdAt: at(1),
  openedAt: null,
  closedAt: null,
  reviewing: false,
  planned: "soon",
  question: null,
  waitsFor: null,
  run: null,
}

const said = (
  issue: Partial<IssueFacts>,
  run?: Partial<RunFacts>,
  fixer: Partial<FixerFacts> = {},
) => {
  const { state, reason, next, owner, what } = issueState(
    { ...ISSUE, ...issue, run: run ? { ...RUN, ...run } : null },
    { ...FIXER, ...fixer },
  )
  return [state, reason, owner, next, ...(what ? [what] : [])].join(" ")
}

const FIX = { status: "fix_running", fixerSince: at(3) } as const
const ASKED = {
  status: "waiting_review",
  question: { by: "triage", ready: true, at: at(4) },
} as const
const FIXER_ASKED = {
  ...ASKED,
  fixerSince: at(3),
  question: { by: "fixer", ready: true, at: at(6) },
} as const

type Case = [
  string,
  string,
  Partial<IssueFacts>,
  Partial<RunFacts>?,
  Partial<FixerFacts>?,
]

const CASES: Case[] = [
  // Triage.
  ["a new issue", "triage soon triage triage", {}],
  [
    "one for the next run",
    "triage scheduled triage triage",
    { planned: "scheduled" },
  ],
  [
    "one that nothing starts",
    "triage unscheduled triage you",
    { planned: "unscheduled" },
  ],
  ["no model", "triage no_model triage you", { planned: "off" }],
  [
    "one being read",
    "triage reading triage triage",
    { reviewing: true, planned: "running" },
  ],
  [
    "an answer of its reporter",
    "triage answered triage triage",
    { status: "open", lastReviewedAt: at(2), answeredAt: at(3) },
  ],
  [
    "a question that is being written",
    "triage writing triage triage",
    { ...ASKED, question: { ...ASKED.question, ready: false } },
  ],
  [
    "an app that Kaido chooses",
    "triage choosing_app triage triage",
    { appUndecided: true, appRouting: true },
  ],
  [
    "one opened again that no fixer had",
    "triage scheduled triage triage",
    { status: "open", planned: "scheduled" },
  ],
  // A person's move.
  ["a question of triage", "needs_you question triage you", ASKED],
  [
    "a question of the fixer",
    "needs_you question fixer you",
    FIXER_ASKED,
    { state: "paused" },
  ],
  [
    "an app to choose",
    "needs_you app triage you",
    { status: "waiting_review", appUndecided: true },
  ],
  [
    "a permission",
    "needs_you permission fixer you",
    FIX,
    { state: "blocked", permission: true },
  ],
  [
    "a session that waits",
    "needs_you session fixer you",
    FIX,
    { state: "blocked" },
  ],
  [
    "a permission for its checks",
    "needs_you permission fixer you",
    FIX,
    { state: "waiting_ci", ciState: CI.permission },
  ],
  [
    "a tool",
    "needs_you tool fixer you",
    FIX,
    { state: "queued", toolAsks: true, waitsForTools: true },
  ],
  [
    "a fixer that is not signed in",
    "needs_you signed_out fixer you",
    FIX,
    { state: "queued" },
    { signedOut: true },
  ],
  [
    "a pull request with a person",
    "needs_you merge fixer you",
    FIX,
    { state: "pr_for_human" },
  ],
  [
    "a pull request, by a repository's setting",
    "needs_you merge fixer you",
    FIX,
    { state: "pr_open" },
  ],
  [
    "a failed fix",
    "needs_you failed fixer you",
    { status: "open", fixerSince: at(3) },
    { state: "failed" },
  ],
  [
    "a stopped fix",
    "needs_you stopped fixer you",
    { status: "open", fixerSince: at(3) },
    { state: "cancelled" },
  ],
  [
    "a fix that failed before any session",
    "needs_you failed fixer you",
    { status: "open" },
    { state: "failed", started: false },
  ],
  [
    "a branch without a pull request",
    "needs_you no_pull_request fixer you",
    { status: "open", fixerSince: at(3) },
    { state: "branch_only" },
  ],
  [
    "one opened again that the fixer had",
    "needs_you reopened fixer you",
    { status: "open", fixerSince: at(3) },
    { state: "merged" },
  ],
  // The fixer's.
  ["a fix in line", "fixing in_line fixer fixer", FIX, { state: "queued" }],
  [
    "a session that starts",
    "fixing working fixer fixer",
    FIX,
    { state: "starting" },
  ],
  ["a session at work", "fixing working fixer fixer", FIX, {}],
  ["a branch", "fixing working fixer fixer", FIX, { state: "branch_pushed" }],
  ["checks", "fixing tests fixer fixer", FIX, { state: "waiting_ci" }],
  [
    "a batch",
    "fixing tests fixer nobody PR 45",
    FIX,
    {
      state: "waiting_ci",
      ciState: CI.batch,
      batch: { id: "b1", queued: false, others: [45] },
    },
  ],
  [
    "a batch that no machine has",
    "waiting machine fixer nobody",
    FIX,
    {
      state: "waiting_ci",
      ciState: CI.batch,
      batch: { id: "b1", queued: true, others: [45] },
    },
  ],
  [
    "a pull request that is tested after another",
    "fixing merge_turn fixer fixer",
    FIX,
    { state: "pr_for_human", ciState: CI.turn },
  ],
  [
    "a batch to come",
    "fixing test_turn fixer nobody",
    FIX,
    {
      state: "waiting_ci",
      ciState: CI.batch,
      batch: { id: null, queued: false, others: [] },
    },
  ],
  [
    "a tool's answer that is there",
    "fixing working fixer fixer",
    FIX,
    { state: "queued", waitsForTools: true },
  ],
  [
    "a question of the fixer that is being written",
    "fixing writing fixer fixer",
    { ...FIXER_ASKED, question: { ...FIXER_ASKED.question, ready: false } },
    { state: "paused" },
  ],
  [
    "a reporter's answer to the fixer",
    "fixing in_line fixer fixer",
    { status: "open", fixerSince: at(3), answeredAt: at(7) },
    { state: "cancelled" },
  ],
  // By itself.
  [
    "its reporter",
    "waiting reporter triage reporter",
    { status: "waiting_reporter", lastReviewedAt: at(2) },
  ],
  [
    "its reporter, for the fixer",
    "waiting reporter fixer reporter",
    { status: "waiting_reporter", fixerSince: at(3) },
    { state: "paused" },
  ],
  [
    "another issue",
    "waiting issue triage nobody Shop #7",
    {
      status: "open",
      waitsFor: { name: "Shop #7", reason: "issue", at: at(2) },
    },
  ],
  [
    "the release of another issue",
    "waiting release triage nobody Shop #7",
    {
      status: "open",
      waitsFor: { name: "Shop #7", reason: "release", at: at(2) },
    },
  ],
  [
    "a pull request, for triage",
    "waiting pull_request triage nobody shop PR 40",
    {
      status: "open",
      waitsFor: { name: "shop PR 40", reason: "pull_request", at: at(2) },
    },
  ],
  [
    "another issue, for the fixer",
    "waiting issue fixer nobody Shop #7",
    FIX,
    { state: "queued", waitsForIssue: "Shop #7" },
  ],
  [
    "a release, for the fixer",
    "waiting release fixer nobody Shop #7",
    FIX,
    { state: "queued", waitsForIssue: "Shop #7", waitsForRelease: true },
  ],
  [
    "a pull request",
    "waiting pull_request fixer nobody shop PR 40",
    FIX,
    { state: "queued", waitsForPull: "shop PR 40" },
  ],
  [
    "a machine",
    "waiting machine fixer nobody",
    FIX,
    { state: "waiting_ci", ciState: CI.queued },
  ],
  [
    "a free place",
    "waiting fix_limit fixer nobody shop is at its limit of 5 at once",
    FIX,
    { state: "queued", limit: 5 },
  ],
  [
    "what stops it from starting",
    "waiting cannot_start fixer nobody",
    FIX,
    { state: "queued", stopped: true },
  ],
  [
    "Claude usage",
    "waiting usage fixer nobody",
    FIX,
    { state: "queued", limited: true },
  ],
  [
    "Claude usage of all runs",
    "waiting usage fixer nobody",
    FIX,
    { state: "queued" },
    { pause: { reason: "usage", by: null } },
  ],
  [
    "a fixer that a person paused",
    "waiting fixer_paused fixer nobody Sam",
    FIX,
    { state: "queued" },
    { pause: { reason: "person", by: "Sam" } },
  ],
  [
    "fixing to be on",
    "waiting fixing_off fixer nobody shop",
    FIX,
    { state: "queued", started: false, fixingOn: false },
  ],
  [
    "fixing to be on, after an answer",
    "waiting fixing_off fixer nobody shop",
    FIXER_ASKED,
    { state: "paused", answerHeld: true },
  ],
  [
    "something outside the code",
    "waiting outside fixer nobody",
    FIX,
    { state: "waiting_outside" },
  ],
  // A person's hold.
  [
    "a hold, whatever else is there",
    "on_hold held fixer you Sam",
    { ...FIXER_ASKED, heldAt: at(8), heldByName: "Sam" },
    { state: "paused" },
  ],
  [
    "a hold of an issue that waited for its reporter",
    "on_hold held triage you Sam",
    { status: "waiting_reporter", heldAt: at(8), heldByName: "Sam" },
  ],
  // Over.
  ...(["fixed", "wont_fix", "not_a_bug", "spam", "recovered"] as const).map(
    (reason): Case => [
      reason,
      `done ${reason} triage nobody`,
      { status: "closed", closeReason: reason, closedAt: at(9) },
    ],
  ),
  [
    "a duplicate",
    "done duplicate triage nobody Shop #7",
    { status: "closed", closeReason: "duplicate", duplicateOf: "Shop #7" },
  ],
  [
    "one closed without a reason",
    "done closed fixer nobody",
    { status: "closed", fixerSince: at(3), heldAt: at(4) },
    { state: "merged" },
  ],
]

describe("the state of an issue", () => {
  it.each(CASES)("%s: %s", (_, expected, issue, run, fixer) => {
    expect(said(issue, run, fixer)).toBe(expected)
  })

  it("shows the newest question, and a live run before an old one", () => {
    // Triage asked before the fixer started, and nothing replaced it.
    expect(said({ ...ASKED, fixerSince: at(3) }, { state: "blocked" })).toBe(
      "needs_you session fixer you",
    )
  })

  it("takes what the pull request says where only that is left", () => {
    const pull = {
      state: "waiting",
      reason: "machine",
      owner: "fixer",
      next: "nobody",
      what: null,
      since: at(5),
    } as const
    expect(said({ ...FIX, pull }, { state: "pr_open" })).toBe(
      "waiting machine fixer nobody",
    )
  })

  it("has words for every state and reason, never the stored ones", () => {
    const words = REASONS.map((reason) => REASON[reason]("Shop #7"))
    for (const text of [...words, ...STATES.map((state) => STATE[state])]) {
      expect(text ?? "").not.toMatch(/^open$|fix running|_/i)
    }
  })

  it("says who needs the person", () => {
    const view = stateView(
      issueState(
        { ...ISSUE, ...FIXER_ASKED, run: { ...RUN, state: "paused" } },
        FIXER,
      ),
    )
    expect(view).toMatchObject({
      title: "Fixer needs you",
      says: null,
      since: at(6).toISOString(),
    })
    expect(stateView(issueState({ ...ISSUE, ...ASKED }, FIXER)).title).toBe(
      "Triage needs you",
    )
  })
})
