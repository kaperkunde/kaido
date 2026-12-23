import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import { COMMENTS } from "@/lib/strings/fix"
import { QUEUE } from "@/lib/strings/review"

import { TriageQueue, type QueueItem } from "./triage-queue"

// The package imports "next/link" without its extension, which Node refuses.
vi.mock("@kaperkunde/ui/button", () => ({
  Button: (props: React.ComponentProps<"button">) => <button {...props} />,
}))
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }) }))
vi.mock("@/lib/actions/review", () => ({}))
vi.mock("./app-choice", () => ({ AppChoice: () => null }))
vi.mock("./triage-form", () => ({ TriageForm: () => null }))
vi.mock("./verdict-picker", () => ({ VerdictPicker: () => null }))

const repo = (id: string) => ({
  id,
  fullName: `acme/${id}`,
  delivery: null,
})

const item = (fixRepos: string[], resumes = false) =>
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
    askedBy: { repoId: "worker", strategy: "pr", resumes },
    recommended: null,
    recommendation: null,
    verdict: null,
    fixRepos: fixRepos.map(repo),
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

const shown = (fixRepos: string[], resumes = true) =>
  renderToStaticMarkup(
    <TriageQueue items={[item(fixRepos, resumes)]} total={1} repos={repos} />,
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
