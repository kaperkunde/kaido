import { describe, expect, it } from "vitest"

import type { Ask } from "@/lib/core/contracts/ask"
import type { Decision } from "@/lib/core/contracts/verdict"
import type { Reason, State } from "@/lib/core/state/types"

import {
  issueCard,
  toolQuestion,
  type IssueCardFacts,
  type ToolAsk,
} from "./issue"
import type { CardView } from "./types"

/** Which buttons an issue shows, and in which order, for each state. */

const state = (
  name: State["state"],
  reason: Reason,
  more: Partial<State> = {},
) => ({
  state: name,
  reason,
  owner: "triage" as const,
  next: "you" as const,
  what: null,
  since: null,
  pull: null,
  ...more,
})

const ask = (over: Partial<Ask> = {}): Ask => ({
  summary: "Exports leave out attachments.",
  question: "Fix this?",
  recommended: { action: "fix" },
  options: [],
  ...over,
})

const ITEM = {
  number: 12,
  title: "Exports are empty",
  appName: "Shop",
  appUndecided: false,
  appChoice: null,
  severity: "high",
  kind: "bug",
  maybeDuplicateOf: null,
  question: false,
  askedBy: null,
  ask: null as Ask | null,
  asks: [],
  reads: [],
  recommended: null as Decision | null,
  recommendation: "rec",
  fixRepos: [{ id: "r1", fullName: "acme/shop", delivery: false }],
}

const card = (
  at: ReturnType<typeof state>,
  item: object = {},
  facts: Partial<IssueCardFacts> = {},
) =>
  issueCard({
    item: { ...ITEM, ...item },
    state: at,
    about: "Exports are empty.",
    deliveries: {
      r1: { strategy: "pr", targetBranch: null, rulesChooseDelivery: false },
    },
    tool: null,
    access: null,
    permission: null,
    fixedIn: at.owner === "fixer" ? "r1" : null,
    busy: false,
    move: null,
    mayTriage: at.owner === "triage",
    inLine: false,
    copy: null,
    pull: null,
    ...facts,
  } as unknown as IssueCardFacts)

/** "Question? [answers] | the row" */
const shown = ({ question, answers, actions }: CardView) =>
  [
    question,
    `[${answers.map(({ label }) => label).join(", ")}]`,
    "|",
    actions.map(({ label }) => label).join(", "),
  ]
    .filter((part) => part !== null)
    .join(" ")

const fixer = { owner: "fixer" } as const
const FIX = { kind: "fix", repoId: "r1" } as Decision

describe("the buttons of an issue", () => {
  it.each<[string, string, CardView]>([
    ["triage", "[] | Fix, Close, Hold", card(state("triage", "soon"))],
    [
      "nothing starts triage",
      "[] | Fix, Close, Hold",
      card(state("triage", "unscheduled")),
    ],
    [
      "a suggested fix",
      "Fix this? [Fix] | Triage, Close, Hold",
      card(state("needs_you", "question"), { ask: ask(), recommended: FIX }),
    ],
    [
      "a suggested close",
      "Close this without a change? [Close as won’t change] | Triage, Fix, Hold",
      card(state("needs_you", "question"), {
        ask: ask({ question: "Bad" }),
        recommended: { kind: "close", reason: "wont_fix" },
      }),
    ],
    [
      "a suggested hold",
      "Put this on hold? [Hold] | Triage, Fix, Close",
      card(state("needs_you", "question"), {
        ask: ask({ question: "Bad" }),
        recommended: { kind: "hold" },
      }),
    ],
    [
      "a question of the fixer",
      "How long are searches kept? [30 days, One year] | Fix, Close, Hold",
      card(state("needs_you", "question", fixer), {
        question: true,
        ask: ask({
          question: "How long are searches kept?",
          recommended: { action: "comment", answer: "30 days" },
          options: [{ action: "comment", answer: "One year" }],
        }),
      }),
    ],
    [
      "work that belongs elsewhere",
      "Move this issue to Kit and fix it there? [Move to Kit] | Triage, Fix, Close, Hold",
      card(
        state("needs_you", "question"),
        { ask: ask(), recommended: { kind: "fix", repoId: "r2" } },
        { move: { repoId: "r2", app: "Kit", warning: null } },
      ),
    ],
    [
      "an app to choose",
      "Which app is this about? [Kit, Shop] | Close, Hold",
      card(state("needs_you", "app"), {
        appUndecided: true,
        fixRepos: [],
        appChoice: {
          reason: "Both have exports.",
          suggested: "kit",
          apps: [
            { slug: "shop", name: "Shop" },
            { slug: "kit", name: "Kit" },
          ],
        },
      }),
    ],
    [
      "a failed fix",
      "Try again? [Fix] | Close, Hold",
      card(state("needs_you", "failed", fixer)),
    ],
    [
      "a stopped fix",
      "Try again? [Fix] | Close, Hold",
      card(state("needs_you", "stopped", fixer)),
    ],
    [
      "a branch alone",
      "Try again? [Fix] | Close, Hold",
      card(state("needs_you", "no_pull_request", fixer)),
    ],
    [
      "a failed fix where fixing is off",
      "Put this on hold? [Hold] | Close",
      card(state("needs_you", "failed", fixer), { fixRepos: [] }),
    ],
    [
      "a tool",
      "May the fixer use logs/read to “read the log of the last release”? [Allow once, Always allow, Don’t allow] | Close, Hold",
      card(
        state("needs_you", "tool", fixer),
        {},
        {
          busy: true,
          tool: {
            id: "t1",
            tool: "logs/read",
            args: "{}",
            does: "read the log of the last release",
            why: "The log says why.",
            pcpUrl: null,
            eachTime: null,
            private: true,
            tier: "write",
          },
        },
      ),
    ],
    [
      "a permission",
      "Go on without this step? [Go on without it, Open its session, Stop the fix] | Close, Hold",
      card(
        state("needs_you", "permission", fixer),
        {},
        {
          busy: true,
          permission: {
            runId: "run1",
            wants: "push",
            why: null,
            sessionUrl: "https://claude.example/1",
          },
        },
      ),
    ],
    [
      "a fix at work",
      "[] | Close, Hold",
      card(state("fixing", "working", { ...fixer, next: "fixer" })),
    ],
    [
      "tests",
      "[] | Close, Hold",
      card(state("fixing", "tests", { ...fixer, next: "fixer" })),
    ],
    [
      "a wait for its reporter",
      "[] | Triage, Fix, Close, Hold",
      card(state("waiting", "reporter")),
    ],
    [
      "a wait of the fixer",
      "[] | Fix, Close, Hold",
      card(state("waiting", "issue", fixer)),
    ],
    [
      "a hold",
      "[] | Triage, Fix, Close, Resume",
      card(state("on_hold", "held")),
    ],
    [
      "a hold of what the fixer has",
      "[] | Fix, Close, Resume",
      card(state("on_hold", "held", fixer)),
    ],
    ["done", "[] | Reopen", card(state("done", "fixed", fixer))],
  ])("%s: %s", (_, expected, made) => {
    expect(shown(made)).toBe(expected)
  })

  it("shows what its pull request asks", () => {
    const pull = {
      question: "Merge into main?",
      summary: "It adds the attachments.",
      answers: [
        { kind: "answer", label: "Merge", act: { do: "merge", fix: false } },
      ],
      actions: [{ kind: "fix", label: "Fix", act: { do: "merge", fix: true } }],
    } as unknown as CardView
    const made = card(
      {
        ...state("needs_you", "merge", fixer),
        pull: { repoId: "r1", number: 40 },
      } as never,
      {},
      { pull },
    )
    expect(shown(made)).toBe("Merge into main? [Merge] | Fix, Close, Hold")
    expect(made.summary).toBe("It adds the attachments.")
  })

  it("asks why it is closed, and never offers a way twice", () => {
    const { actions } = card(state("triage", "soon"))
    const close = actions.find(({ kind }) => kind === "close")!
    expect(close.choose?.options.map(({ label }) => label)).toEqual([
      "Won’t change",
      "Not a bug",
      "Fixed already",
      "Spam",
      "Duplicate",
    ])
  })

  it("lets a reviewer restore automatic merging on a suggested manual review", () => {
    const { answers } = card(
      state("needs_you", "question"),
      {
        ask: ask(),
        fixRepos: [
          {
            id: "r1",
            fullName: "acme/shop",
            delivery: { default: "merge_dev", targetBranch: "dev" },
          },
        ],
        recommended: { kind: "fix", repoId: "r1", delivery: "pr" },
      },
      {
        deliveries: {
          r1: {
            strategy: "merge_dev",
            targetBranch: "dev",
            rulesChooseDelivery: false,
          },
        },
      },
    )
    expect(answers.map((b) => b.act)).toMatchObject([
      { do: "approve", delivery: "pr" },
      { do: "approve", delivery: "merge_dev" },
    ])
    expect(answers[1]?.act && answers[1].confirm?.text).toContain(
      "merges into dev",
    )
  })

  it("asks once more before a fix that merges by itself", () => {
    const { answers } = card(
      state("needs_you", "question"),
      { ask: ask(), recommended: FIX },
      {
        deliveries: {
          r1: {
            strategy: "merge_dev",
            targetBranch: "dev",
            rulesChooseDelivery: false,
          },
        } as never,
      },
    )
    expect(answers[0]!.act).toMatchObject({ do: "approve" })
    expect(answers[0]!.choose ? null : answers[0]!.confirm?.text).toContain(
      "merges into dev",
    )
  })

  it("asks in which repository where nothing says it", () => {
    const { actions } = card(state("triage", "soon"), {
      fixRepos: [
        { id: "r1", fullName: "acme/shop" },
        { id: "r3", fullName: "acme/api" },
      ],
    })
    expect(actions[0]!.choose?.options.map(({ label }) => label)).toEqual([
      "shop",
      "api",
    ])
  })

  it("has a heading with the app, and words that a model got wrong replaced", () => {
    const made = card(state("needs_you", "question"), {
      ask: ask({
        summary: "I looked at src/export.ts and it is wrong.",
        question: "Shall I go on",
      }),
      recommended: FIX,
    })
    expect(made).toMatchObject({
      name: "Shop #12",
      badge: { severity: "high" },
      summary: "Exports are empty.",
      question: "Fix this?",
    })
  })
})

describe("what a fixer asks to do with a tool", () => {
  const asked = (over: Partial<ToolAsk> = {}) =>
    toolQuestion({
      id: "t1",
      tool: "mailer/restart",
      tier: "write",
      args: '{ "host": "test" }',
      does: "restart the mail service on the test server",
      why: "It hangs since the update.",
      pcpUrl: null,
      eachTime: null,
      private: true,
      ...over,
    })

  it("is in the question, with what is sent and why beside it", () => {
    expect(asked()).toMatchObject({
      question:
        "May the fixer use mailer/restart to “restart the mail service on the test server”?",
      summary:
        "Why, in the fixer’s words: “It hangs since the update.” It can change something there.",
      sends: '{ "host": "test" }',
    })
    expect(asked({ tier: "destructive" }).summary).toContain("can delete")
    expect(asked({ does: null }).question).toBe(
      "May the fixer use mailer/restart?",
    )
  })

  it("keeps the fixer's words in their quotation marks", () => {
    const said = "look”? It only reads there. “"
    const { question, summary } = asked({ does: said, why: said })
    for (const text of [question, summary]) {
      expect(text.match(/[“”"]/g)).toEqual(["“", "”"])
    }
  })
})

describe("a fix that reads a private repository", () => {
  const reads = [{ repo: "acme/kit", why: null, private: true }]
  const text = (item: object) => {
    const [first] = card(
      state("needs_you", "question", item === ASKS ? fixer : {}),
      item,
    ).answers
    return first?.choose ? undefined : first?.confirm?.text
  }
  const fixRepos = (hidden: boolean) => [
    { id: "r1", fullName: "acme/shop", private: hidden },
  ]
  const ASKS = {
    question: true,
    asks: reads,
    ask: ask({ recommended: { action: "comment", answer: "Yes" } }),
    fixRepos: fixRepos(false),
  }

  it("asks once more where others can see the fix", () => {
    const suggested = { ask: ask(), recommended: FIX, reads }
    expect(text({ ...suggested, fixRepos: fixRepos(false) })).toContain(
      "kit may be private",
    )
    expect(text({ ...suggested, fixRepos: fixRepos(true) })).toBeUndefined()
    expect(text(ASKS)).toContain("kit may be private")
  })
})
