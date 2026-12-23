import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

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

const item = (fixRepos: string[]) =>
  ({
    number: 7,
    title: "Export leaves out attachments",
    appName: "Study",
    kind: null,
    severity: null,
    appChoice: null,
    fixerNote: "Which limit?",
    fixerNoteStep: "fix",
    question: true,
    askedBy: { repoId: "worker", strategy: "pr" },
    recommended: null,
    recommendation: null,
    verdict: null,
    fixRepos: fixRepos.map(repo),
  }) as unknown as QueueItem

const landing = { strategy: "pr", targetBranch: null } as const
const repos = {
  web: { ...landing, rulesChooseDelivery: false },
  worker: { ...landing, rulesChooseDelivery: false },
}

const shown = (fixRepos: string[]) =>
  renderToStaticMarkup(
    <TriageQueue items={[item(fixRepos)]} total={1} repos={repos} />,
  )

describe("a fixer's question on a card", () => {
  it("is answered in the repository that asked, not the first one", () => {
    const html = shown(["web", "worker"])
    expect(html).toContain(QUEUE.askedIn("acme/worker"))
    expect(html).toContain(QUEUE.effect.pr("worker"))
    expect(html).not.toContain("<select")
  })

  it("asks where to fix once that repository no longer allows it", () => {
    const html = shown(["web"])
    expect(html).toContain(QUEUE.askedGone)
    expect(html).toContain(QUEUE.chooseRepo)
    expect(html).not.toContain(QUEUE.effect.pr("web"))
  })
})
