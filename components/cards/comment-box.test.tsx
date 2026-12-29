import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import { CommentBox, readersOf } from "./comment-box"

// The package imports "next/link" without its extension, which Node refuses.
vi.mock("@kaperkunde/ui/button", () => ({
  Button: (props: React.ComponentProps<"button">) => <button {...props} />,
}))
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }) }))
vi.mock("@/lib/actions/chat", () => ({}))
vi.mock("@/lib/actions/review", () => ({}))

const copy = { forge: "GitHub", public: true }

describe("who sees a comment", () => {
  it("is a choice for an issue", () => {
    const labels = (of: "issue" | "pull", at: typeof copy | null) =>
      readersOf(of, at).map(({ label }) => label)
    expect(labels("issue", copy)).toEqual(["GitHub", "Team only", "Watchers"])
    // It stays in Kaido anyway.
    expect(labels("issue", null)).toEqual(["Team only", "Watchers"])
    expect(labels("pull", copy)).toEqual([])
  })

  it("starts as a comment, and says where it goes", () => {
    const html = renderToStaticMarkup(
      <CommentBox
        of="issue"
        talk={{ owner: "fixer", about: { number: 1 }, copy, sends: true }}
        onDone={() => {}}
        onCancel={() => {}}
      />,
    )
    expect(html).toContain("Who sees it")
    expect(html).toContain("Anyone can read it there.")
    expect(html).toContain("Comment and send to fixer")
  })
})
