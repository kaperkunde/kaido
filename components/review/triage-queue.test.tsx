import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import type { Ask } from "@/lib/core/contracts/ask"
import { oneLine } from "@/lib/core/fix/cut"
import { ABANDON, RESUME } from "@/lib/strings/fix"
import { READS } from "@/lib/strings/reads"
import { CARD, QUEUE } from "@/lib/strings/review"
import { ASK } from "@/test/ask"

import { TriageQueue, type QueueItem } from "./triage-queue"
import { WaitingDecision } from "./waiting-decision"

// The package imports "next/link" without its extension, which Node refuses.
vi.mock("@kaperkunde/ui/button", () => ({
  Button: ({
    variant,
    ...props
  }: React.ComponentProps<"button"> & { variant?: string }) => (
    <button data-variant={variant ?? "main"} {...props} />
  ),
}))
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }) }))
vi.mock("@/lib/actions/review", () => ({}))
vi.mock("@/lib/actions/fix", () => ({}))
vi.mock("./app-choice", () => ({ AppChoice: () => null }))
vi.mock("./triage-form", () => ({ TriageForm: () => null }))
vi.mock("./verdict-picker", () => ({ VerdictPicker: () => null }))

const repo = (id: string) => ({
  id,
  fullName: `acme/${id}`,
  private: false,
  delivery: null,
})

const item = (fixRepos: string[], over: Partial<QueueItem> = {}) =>
  ({
    number: 7,
    title: "Export leaves out attachments",
    appName: "Study",
    kind: null,
    severity: null,
    appChoice: null,
    app: "study",
    fixerNote: "Which limit?",
    ask: ASK,
    fixerNoteStep: "fix",
    question: true,
    askedBy: { runId: "run", repoId: "worker", strategy: "pr", resumes: true },
    closeAdvice: null,
    recommended: null,
    recommendation: null,
    verdict: null,
    fixRepos: fixRepos.map(repo),
    reads: [],
    asks: [],
    readRepos: [],
    ...over,
  }) as unknown as QueueItem

const suggests = (
  recommended: QueueItem["recommended"],
  ask: Partial<Ask> = {},
): Partial<QueueItem> => ({
  fixerNote: null,
  question: false,
  askedBy: null,
  recommended,
  ask: { ...ASK, options: [], ...ask },
})

const landing = { strategy: "pr", targetBranch: null } as const
const repos = {
  web: { ...landing, rulesChooseDelivery: false },
  worker: { ...landing, rulesChooseDelivery: false },
}

const shown = (fixRepos: string[], over?: Partial<QueueItem>) =>
  renderToStaticMarkup(
    <TriageQueue items={[item(fixRepos, over)]} total={1} repos={repos} />,
  )
/** What can be pressed before anything is opened. */
const row = (html: string) =>
  [
    ...html
      .split("<details")[0]!
      .replace(/<div id="[^"]*-more" hidden="".*?<\/div>/, "")
      .matchAll(/<button data-variant="(\w+)"[^>]*>([^<]*)<\/button>/g),
  ].map(([, variant, label]) => [variant, label])

describe("the card of what waits", () => {
  const ask: Ask = {
    summary: "Dark mode ignores the <b>system</b>.",
    question: "Follow the system?",
    why: "The docs settle <i>neither</i>.",
    done: "The colours are pushed.",
    recommended: { action: "comment", answer: "Follow it", then: "It goes." },
    options: [
      { action: "comment", answer: "Keep it" },
      { action: "close_wont_fix" },
    ],
  }

  it("says whether triage or the fixer asks", () => {
    const stage = (over: Partial<QueueItem>) =>
      Object.values(CARD.stage).filter((name) =>
        shown(["worker"], over).includes(`>${name}</span>`),
      )
    expect(stage({ fixerNoteStep: null })).toEqual([CARD.stage.triage])
    expect(stage({ fixerNoteStep: "fix" })).toEqual([CARD.stage.fixing])
    expect(stage({ fixerNoteStep: "reproduce" })).toEqual([CARD.stage.fixing])
  })

  it("says what it is about, what is asked, and has every answer in one row", () => {
    const html = shown(["worker"], { ask, fixerNote: "A long story." })
    const order = [
      "Export leaves out attachments",
      "Dark mode ignores the &lt;b&gt;system&lt;/b&gt;.",
      "Follow the system?",
      "The docs settle &lt;i&gt;neither&lt;/i&gt;.",
      ">Follow it</button>",
      ">Keep it</button>",
      `>${QUEUE.approve.close.wont_fix}</button>`,
      `>${QUEUE.more}</button>`,
      `>${CARD.other}</button>`,
      `(${ABANDON.recommended}): It goes.`,
      "<details",
      "The colours are pushed.",
      "A long story.",
      ABANDON.cancelFix,
    ].map((words) => html.indexOf(words))
    expect(order).not.toContain(-1)
    expect(order).toEqual([...order].sort((a, b) => a - b))
    // One of them is the main button.
    expect(row(html)).toEqual([
      ["main", "Follow it"],
      ["outline", "Keep it"],
      ["outline", QUEUE.approve.close.wont_fix],
      ["outline", QUEUE.more],
    ])
    // Only what a button does not say itself stands below them.
    expect(html.split("<details")[0]!.match(/<li class="break/g)).toHaveLength(
      1,
    )
  })

  it("opens the whole reasoning where the card has only its start", () => {
    const reasoning = `${"The page is wrong. ".repeat(30)}The end.`
    const card = (why: string) =>
      shown(["web"], {
        ...suggests({ kind: "hold" }, { why, recommended: { action: "hold" } }),
        verdict: { reasoning, label: null },
      } as unknown as Partial<QueueItem>).split("<details")[0]!
    const more = />More<\/button>/g
    const cut = card(oneLine(reasoning, 400))
    expect(cut).toMatch(/aria-expanded="false"[^>]*>More<\/button><\/div>/)
    expect(cut.match(more)).toHaveLength(2)
    // Not a second time in the details.
    expect(
      shown(["web"], {
        ...suggests({ kind: "hold" }, { why: oneLine(reasoning, 400) }),
        verdict: { reasoning, label: null },
      } as unknown as Partial<QueueItem>),
    ).not.toContain(CARD.reasoning)
    // Its own words are whole already: only the buttons have a More.
    const own = card("Only a person can say.")
    expect(own).toContain("Only a person can say.")
    expect(own.match(more)).toHaveLength(1)
  })

  it("recommends closing what is fixed already", () => {
    const html = shown(["worker"], {
      ask: { ...ask, recommended: { action: "close_fixed" }, options: [] },
      recommended: { kind: "close", reason: "fixed" },
    })
    expect(row(html)[0]).toEqual(["main", "Close as fixed"])
    expect(html).not.toContain(`>${QUEUE.approve.fix}</button>`)
  })

  it("is the same on the issue's page", () => {
    const { recommended, ...rest } = item(["worker"], { ask })
    const html = renderToStaticMarkup(
      <WaitingDecision
        repos={repos}
        detail={
          {
            issue: { ...rest, appUndecided: false },
            awaiting: { ...rest, recommended, reasoning: "", label: null },
            fixRepos: rest.fixRepos,
            readRepos: [],
          } as unknown as React.ComponentProps<typeof WaitingDecision>["detail"]
        }
      />,
    )
    expect(row(html)).toEqual(row(shown(["worker"], { ask })))
    expect(html).toContain("Follow the system?")
    // The page has it.
    expect(html).not.toContain(rest.title)
  })

  it("asks nothing while the card is not complete", () => {
    const html = shown(["worker"], { ask: null })
    expect(html).toContain(CARD.preparing)
    expect(row(html).map(([variant]) => variant)).not.toContain("main")
  })
})

describe("an issue whose question is not ready", () => {
  it("is a row with a link, also where nothing else waits", () => {
    const html = renderToStaticMarkup(
      <TriageQueue
        items={[]}
        preparing={[{ number: 9, title: "Export <b>fails</b>" }]}
        total={0}
        repos={repos}
      />,
    )
    expect(html).toContain('href="/issues/9"')
    expect(html).toContain("#9 Export &lt;b&gt;fails&lt;/b&gt;")
    expect(html).toContain(QUEUE.preparing)
    expect(row(html)).toEqual([])
  })
})

describe("a fixer's question on a card", () => {
  it("is answered in the repository that asked, not the first one", () => {
    const html = shown(["web", "worker"])
    expect(html).toContain(QUEUE.askedIn("acme/worker"))
    expect(html).not.toContain("<select")
  })

  it("asks where to fix once that repository no longer allows it", () => {
    const html = shown(["web"])
    expect(html).toContain(QUEUE.askedGone)
    expect(html).toContain(QUEUE.chooseRepo)
    expect(html).toMatch(/disabled=""[^>]*>Yes, go on</)
  })

  it("says that it was answered where fixing is off", () => {
    const askedBy = item([]).askedBy!
    const held = RESUME.held("acme/worker")
    expect(
      shown([], { askedBy: { ...askedBy, answeredFor: null } }),
    ).not.toContain(held)
    expect(
      shown([], { askedBy: { ...askedBy, answeredFor: "acme/worker" } }),
    ).toContain(held)
  })

  it("can always be cancelled, also where fixing is off", () => {
    for (const html of [shown(["worker"]), shown([])]) {
      expect(html).toContain(`>${ABANDON.cancelFix}</button>`)
    }
    expect(shown(["web"], suggests({ kind: "hold" }))).not.toContain(
      ABANDON.cancelFix,
    )
  })
})

describe("a card with a suggestion", () => {
  const hold = suggests(
    { kind: "hold" },
    { recommended: { action: "hold" }, options: [{ action: "fix" }] },
  )

  it("has Fix beside it, and says only what that does not say", () => {
    const html = shown(["web"], hold)
    expect(row(html).slice(0, 2)).toEqual([
      ["main", QUEUE.approve.hold],
      ["outline", QUEUE.approve.fix],
    ])
    expect(html).not.toContain(QUEUE.effect.pr)
    const fix = suggests(
      { kind: "fix", repoId: "web" },
      { recommended: { action: "fix" } },
    )
    expect(shown(["web"], fix)).not.toContain(`(${ABANDON.recommended})`)
    expect(shown(["web", "worker"], fix)).toContain(QUEUE.effect.where("web"))
    const merges = renderToStaticMarkup(
      <TriageQueue
        items={[item(["web"], fix)]}
        total={1}
        repos={{ web: { ...repos.web, strategy: "merge_dev" } }}
      />,
    )
    expect(merges).toContain(QUEUE.effect.merge("dev"))
    // Of several, the repository is chosen first.
    expect(shown(["web", "worker"], hold)).toMatch(
      /aria-expanded="false"[^>]*>Fix</,
    )
  })

  it("says so where fixing is on nowhere, and where to switch it on", () => {
    const html = shown([], hold)
    expect(html).not.toContain(`>${QUEUE.approve.fix}</button>`)
    expect(html).toContain(QUEUE.fixingOff("Study"))
    expect(html).toContain('href="/apps/study/fix"')
  })

  it("has no button for what is not suggested, or is none of an issue's", () => {
    const html = shown(
      ["web"],
      suggests(
        { kind: "hold" },
        {
          recommended: { action: "hold" },
          options: [{ action: "duplicate" }, { action: "merge" }],
        },
      ),
    )
    expect(row(html).map(([, label]) => label)).toEqual([
      QUEUE.approve.hold,
      QUEUE.more,
    ])
  })

  it("has Hold behind More, unless the session says what it is for", () => {
    const fix = (then?: string) =>
      shown(
        ["web"],
        suggests(
          { kind: "fix", repoId: "web" },
          {
            recommended: { action: "fix" },
            options: [{ action: "hold", ...(then ? { then } : {}) }],
          },
        ),
      )
    expect(fix()).toContain(`>${QUEUE.approve.hold}</button>`)
    expect(row(fix()).map(([, label]) => label)).toEqual([
      QUEUE.approve.fix,
      QUEUE.more,
    ])
    expect(row(fix("Until the key is there."))).toContainEqual([
      "outline",
      QUEUE.approve.hold,
    ])
    expect(fix("Until the key is there.")).toContain("Until the key is there.")
  })
})

describe("the repositories a fix reads, on a card", () => {
  const core = { repo: "acme/core", why: "Its rules.", private: true }

  it("are out of the way when there are none", () => {
    expect(shown(["web", "worker"])).not.toContain(READS.title)
  })

  it("show with the reason, and warn before something private can leak", () => {
    const html = shown(["web"], {
      ...suggests(
        { kind: "fix", repoId: "web" },
        { recommended: { action: "fix" } },
      ),
      reads: [core],
    })
    expect(html).toContain("acme/core")
    expect(html).toContain("Its rules.")
    expect(html).toContain(READS.warning(["acme/core"], "acme/web"))
  })

  it("are given with one tap when the fixer asks", () => {
    const html = shown(["web", "worker"], { asks: [core] })
    expect(html).toContain(READS.give(["acme/core"]))
    expect(html).toContain(READS.warning(["acme/core"], "acme/worker"))
  })
})
