import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import type { ReviewProgress as Progress } from "@/lib/core/review/progress"
import { PROGRESS } from "@/lib/strings/review"

import { ReviewProgress } from "./review-progress"

// The package imports "next/link" without its extension, which Node refuses.
vi.mock("@kaperkunde/ui/button", () => ({
  Button: (props: React.ComponentProps<"button">) => <button {...props} />,
}))
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }) }))
vi.mock("@/lib/actions/review", () => ({ reviewIssueAction: vi.fn() }))

const html = (state: Progress["state"], at: string | null = null) =>
  renderToStaticMarkup(<ReviewProgress number={7} review={{ state, at }} />)

describe("the review of a new issue", () => {
  it("has no button while a review runs or cannot", () => {
    expect(html("running")).toContain(PROGRESS.running)
    expect(html("off")).toContain(PROGRESS.off)
    for (const state of ["running", "off"] as const) {
      expect(html(state)).not.toContain("<button")
    }
  })

  it("says when it runs, and can be started before that", () => {
    const at = new Date(Date.now() + 5 * 60 * 60_000).toISOString()
    expect(html("scheduled", at)).toContain("Triage in 5 hours")
    expect(html("scheduled", at)).toContain(PROGRESS.now)
    expect(html("unscheduled")).toContain(PROGRESS.now)
    // New issues reviewed as they come in are always here.
    expect(html("soon")).toContain(PROGRESS.soon)
    expect(html("soon")).toContain(PROGRESS.now)
  })
})
