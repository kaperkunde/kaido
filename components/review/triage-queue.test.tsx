import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import { ABANDON, COMMENTS } from "@/lib/strings/fix"
import { READS } from "@/lib/strings/reads"
import { QUEUE } from "@/lib/strings/review"

import { TriageQueue, type QueueItem } from "./triage-queue"

// The package imports "next/link" without its extension, which Node refuses.
vi.mock("@kaperkunde/ui/button", () => ({
  Button: (props: React.ComponentProps<"button">) => <button {...props} />,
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

const item = (
  fixRepos: string[],
  resumes = false,
  over: Partial<QueueItem> = {},
) =>
  ({
    number: 7,
    title: "Export leaves out attachments",
    appName: "Study",
    kind: null,
    severity: null,
    appChoice: null,
    app: "study",
    fixerNote: "Which limit?",
    fixerNoteStep: "fix",
    question: true,
    askedBy: { runId: "run", repoId: "worker", strategy: "pr", resumes },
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

const held = (fixRepos: string[]) =>
  ({
    ...item(fixRepos),
    fixerNote: null,
    question: false,
    askedBy: null,
    recommended: { kind: "hold" },
  }) as unknown as QueueItem

const landing = { strategy: "pr", targetBranch: null } as const
const repos = {
  web: { ...landing, rulesChooseDelivery: false },
  worker: { ...landing, rulesChooseDelivery: false },
}

const shown = (fixRepos: string[], resumes = true, over?: Partial<QueueItem>) =>
  renderToStaticMarkup(
    <TriageQueue
      items={[item(fixRepos, resumes, over)]}
      total={1}
      repos={repos}
    />,
  )

describe("a fixer's question on a card", () => {
  it("is answered in the repository that asked, not the first one", () => {
    const html = shown(["web", "worker"])
    expect(html).toContain(QUEUE.askedIn("acme/worker"))
    expect(html).toContain(QUEUE.effect.pr("worker"))
    expect(html).not.toContain("<select")
  })

  it("goes on with one tap, while the session waits", () => {
    expect(shown(["web", "worker"])).toContain(COMMENTS.goOn)
    expect(shown(["web", "worker"], false)).not.toContain(COMMENTS.goOn)
    // Another repository is a new run: that needs a choice first.
    expect(shown(["web"])).not.toContain(COMMENTS.goOn)
  })

  it("asks where to fix once that repository no longer allows it", () => {
    const html = shown(["web"])
    expect(html).toContain(QUEUE.askedGone)
    expect(html).toContain(QUEUE.chooseRepo)
    expect(html).not.toContain(QUEUE.effect.pr("web"))
  })
})

describe("the ways out beside a question", () => {
  it("always has one to cancel the fix, also where fixing is off", () => {
    for (const html of [shown(["worker"]), shown([])]) {
      expect(html).toContain(`>${ABANDON.cancelFix}</button>`)
      expect(html).not.toContain(ABANDON.closeIssue)
    }
  })

  it("has one to close it where the fixer advises that, with why", () => {
    const html = shown(["worker"], true, {
      closeAdvice: { reason: "wont_fix", why: "It is <b>meant</b> so." },
    })
    expect(html).toContain(`>${ABANDON.closeIssue}</button>`)
    expect(html).toContain(ABANDON.advises.wont_fix)
    expect(html).toContain("It is &lt;b&gt;meant&lt;/b&gt; so.")
  })

  it("has neither without a question", () => {
    const html = shown(["web"], false, { question: false, askedBy: null })
    expect(html).not.toContain(ABANDON.cancelFix)
  })
})

describe("a card whose suggestion is not a fix", () => {
  const card = (fixRepos: string[]) =>
    renderToStaticMarkup(
      <TriageQueue items={[held(fixRepos)]} total={1} repos={repos} />,
    )

  it("has Fix as a button beside the suggestion", () => {
    const html = card(["web"])
    expect(html).toContain(`>${QUEUE.approve.hold}</button>`)
    expect(html).toContain(`>${QUEUE.approve.fix}</button>`)
    expect(html).not.toContain("<details")
  })

  it("says so where fixing is on nowhere, and where to switch it on", () => {
    const html = card([])
    expect(html).not.toContain(`>${QUEUE.approve.fix}</button>`)
    expect(html).toContain(QUEUE.fixingOff("Study"))
    expect(html).toContain('href="/apps/study/fix"')
  })
})

describe("the repositories a fix reads, on a card", () => {
  const core = { repo: "acme/core", why: "Its rules.", private: true }

  it("are out of the way when there are none", () => {
    expect(shown(["web", "worker"])).not.toContain(READS.title)
  })

  it("show with the reason, and warn before something private can leak", () => {
    const html = shown(["web"], false, {
      question: false,
      askedBy: null,
      recommended: { kind: "fix", repoId: "web" },
      reads: [core],
    })
    expect(html).toContain("acme/core")
    expect(html).toContain("Its rules.")
    expect(html).toContain(READS.warning(["acme/core"], "acme/web"))
  })

  it("are given with one tap when the fixer asks", () => {
    const html = shown(["web", "worker"], true, { asks: [core] })
    expect(html).toContain(READS.give(["acme/core"]))
    expect(html).toContain(READS.warning(["acme/core"], "acme/worker"))
  })
})
