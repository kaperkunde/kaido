import { describe, expect, it } from "vitest"

import type { PullRow } from "@/lib/core/pulls/list"
import type { Reason, State } from "@/lib/core/state/types"

import { pullCard } from "./pull"
import type { CardView } from "./types"

/** Which buttons a pull request shows, and in which order. */

const ask = (action: string, question = "Bad") => ({
  summary: "It adds the attachments.",
  question,
  recommended: { action },
  options: [],
})

const PULL = {
  repoId: "r1",
  number: 40,
  title: "Add attachments",
  head: "h",
  base: "main",
  github: true,
  onGithub: false,
  merged: false,
  closed: false,
  draft: false,
  draftWhy: null,
  dropped: false,
  block: null,
  batch: null,
  issue: null,
  openedBy: "team",
  fixer: null,
  fixRun: null,
  hold: null,
  toFix: null,
  opinion: { verdict: "merge", summary: "It is fine.", state: "made" },
  ask: ask("merge"),
  checks: "passed",
  conflicts: false,
  notStarted: [],
  ownBranch: true,
  fixing: true,
  protectedChange: null,
  inMain: null,
  waitsFor: null,
  step: null,
  change: null,
  wrong: null,
  hadFixer: false,
}

const card = (
  name: State["state"],
  reason: Reason,
  over: object = {},
  owner: State["owner"] = "triage",
) => {
  const at = {
    state: name,
    reason,
    owner,
    next: "you",
    what: null,
    since: null,
  }
  return pullCard({
    pull: { ...PULL, ...over, at, state: at } as unknown as PullRow,
    app: "Shop",
    copy: { forge: "GitHub", public: true },
    issue: null,
  })
}

const shown = ({ question, answers, actions }: CardView) =>
  [
    question,
    `[${answers.map(({ label }) => label).join(", ")}]`,
    "|",
    actions.map(({ label }) => label).join(", "),
  ]
    .filter((part) => part !== null)
    .join(" ")

const RED = { checks: "failed", toFix: "Its tests fail." }

describe("the summary of a draft", () => {
  const summary = (waitsFor: string) =>
    card("waiting", "dependency", {
      ask: null,
      draft: true,
      draftWhy: {},
      change: "Adds a page.",
      waitsFor,
    }).summary

  it("keeps the reason and the next step whole, before what it changes", () => {
    const why =
      "It is a draft that waits for #4. Its description says: Pending #4. Next: Update it."
    expect(summary(why)).toBe(why)
    expect(summary("It is a draft.")).toBe("Adds a page. It is a draft.")
  })
})

describe("the buttons of a pull request", () => {
  it.each<[string, string, CardView]>([
    [
      "ready to merge",
      "Merge into main? [Merge] | Triage, Fix, Close, Hold",
      card("needs_you", "merge"),
    ],
    [
      "one of the fixer",
      "Merge into main? [Merge] | Fix, Close, Hold",
      card("needs_you", "merge", {}, "fixer"),
    ],
    [
      "something to put right",
      "Send it to the fixer? [Fix] | Merge anyway, Triage, Close, Hold",
      card("needs_you", "question", {
        toFix: "The list is not sorted.",
        ask: ask("fix"),
      }),
    ],
    [
      "red",
      "Send it to the fixer? [Fix] | Triage, Close, Hold",
      card("needs_you", "question", { ...RED, ask: ask("fix") }),
    ],
    [
      "red after the fixer",
      "Send it back to the fixer? [Fix] | Triage, Close, Hold",
      card("needs_you", "question", {
        ...RED,
        ask: ask("fix"),
        hadFixer: true,
      }),
    ],
    [
      "a step before the merge",
      "Is the new privacy notice online? [Yes, merge, Not yet] | Triage, Fix, Close",
      card("needs_you", "question", {
        hold: "The notice has to be online first.",
        step: { text: "Put it online.", question: null, more: null },
        opinion: { ...PULL.opinion, verdict: "hold" },
        ask: ask("hold", "Is the new privacy notice online?"),
      }),
    ],
    [
      "one to close",
      "Close this without merging? [Close] | Merge anyway, Triage, Fix, Hold",
      card("needs_you", "question", {
        opinion: { ...PULL.opinion, verdict: "close" },
        ask: ask("close_pull_request"),
      }),
    ],
    [
      "a merge that is blocked",
      "Merge this one on GitHub? [Merge on GitHub, Check again] | Triage, Fix, Close, Hold",
      card("needs_you", "blocked_merge", {
        ask: null,
        block: {
          code: "rules",
          why: "The branch is protected.",
          said: null,
          steps: [],
          pullUrl: "https://github.com/acme/shop/pull/40",
        },
      }),
    ],
    [
      "at work",
      "[] | Close, Hold",
      card(
        "fixing",
        "working",
        { onGithub: true, fixer: { state: "running" }, opinion: null },
        "fixer",
      ),
    ],
    [
      "being read",
      "[] | Merge, Fix, Close, Hold",
      card("triage", "reading", { ask: null, opinion: null }),
    ],
    [
      "a draft",
      "[] | Triage, Close, Hold",
      card("waiting", "author", { ask: null, draft: true }),
    ],
    [
      "on hold",
      "[] | Triage, Close, Resume",
      card("on_hold", "held", { ask: null }),
    ],
    [
      "one in line for the fixer",
      "[] | Merge, Close, Hold",
      card(
        "fixing",
        "in_line",
        { ...RED, fixer: { state: "queued" } },
        "fixer",
      ),
    ],
    ["merged", "[] |", card("done", "merged", { merged: true })],
    ["closed", "[] |", card("done", "closed", { closed: true })],
  ])("%s: %s", (_, expected, made) => {
    expect(shown(made).trim()).toBe(expected)
  })

  it("asks once more where something speaks against the merge", () => {
    const text = (over: object) => {
      const [first] = card("needs_you", "merge", over).answers
      return first?.choose ? undefined : first?.confirm?.text
    }
    expect(text({})).toBeUndefined()
    expect(text({ checks: "none" })).toBe("No checks ran on this pull request.")
    expect(text({ protectedChange: "It changes a workflow." })).toBe(
      "It changes a workflow.",
    )
    expect(text({ hold: "Not before Monday." })).toContain("Not before Monday.")
  })

  it("says what is wrong with one for the fixer that nobody described", () => {
    const wrong = "These checks fail: test."
    const summary = (over: object) =>
      card("fixing", "in_line", { wrong, ...over }, "fixer").summary
    expect(summary({})).toBe(wrong)
    expect(summary({ change: "It pins Node." })).toBe("It pins Node.")
    expect(summary({ fixer: { state: "queued", merge: true } })).toBe(
      `${wrong} It merges by itself once its tests pass.`,
    )
  })

  it("takes the severity and title of its issue", () => {
    expect(
      card("needs_you", "merge", {
        issue: { severity: "high", title: "Exports are empty", summary: "" },
      }),
    ).toMatchObject({
      name: "Shop PR 40",
      title: "Exports are empty",
      badge: { severity: "high" },
    })
    expect(card("needs_you", "merge", { openedBy: "bots" }).badge).toEqual({
      kind: "update",
    })
    expect(card("needs_you", "merge").badge).toBeNull()
  })
})
