import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import { CompletedToggle, hidesCompleted } from "./completed-toggle"

// Its link needs Next's bundler.
vi.mock("@kaperkunde/ui/button", () => ({
  ButtonLink: ({ href, children }: { href: string; children: string }) => (
    <a href={href}>{children}</a>
  ),
}))

const shown = (hidden: boolean, query?: Record<string, string>) =>
  renderToStaticMarkup(
    <CompletedToggle path="/pull-requests" hidden={hidden} query={query} />,
  )

describe("the button that hides what is completed", () => {
  it("hides, then shows everything again, and keeps the other filters", () => {
    expect(shown(false)).toContain('href="/pull-requests?completed=hidden"')
    expect(shown(false)).toContain("Hide completed")
    expect(shown(true)).toContain('href="/pull-requests"')
    expect(shown(true)).toContain("Show completed")
    expect(shown(true, { repo: "r1" })).toContain(
      'href="/pull-requests?repo=r1"',
    )
  })

  it("shows everything for any other address", () => {
    expect(hidesCompleted({ completed: "hidden" })).toBe(true)
    expect(hidesCompleted({})).toBe(false)
    expect(hidesCompleted({ completed: ["hidden", "x"] })).toBe(false)
  })
})
