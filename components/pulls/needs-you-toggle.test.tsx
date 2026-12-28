import { renderToStaticMarkup } from "react-dom/server"
import { expect, it, vi } from "vitest"

import { paths } from "@/lib/core/urls"

import { NeedsYouToggle, onlyNeedsYou } from "./needs-you-toggle"

// Its link needs Next's bundler.
vi.mock("@kaperkunde/ui/button", () => ({
  ButtonLink: ({ href, children }: { href: string; children: string }) => (
    <a href={href}>{children}</a>
  ),
}))

const shown = (only: boolean, query?: Record<string, string>) =>
  renderToStaticMarkup(<NeedsYouToggle only={only} count={3} query={query} />)

it("shows only what needs you, then all again, and keeps the other filters", () => {
  expect(shown(false)).toBe(
    `<a href="${paths.pullsNeedingYou()}">Needs you (3)</a>`,
  )
  expect(shown(false, { repo: "r1" })).toContain("?repo=r1&amp;needs=you")
  expect(shown(true)).toBe('<a href="/pull-requests">Show all</a>')
  expect(shown(true, { repo: "r1" })).toContain('"/pull-requests?repo=r1"')
})

it("reads the address that the badge leads to", () => {
  const { searchParams } = new URL(paths.pullsNeedingYou(), "http://localhost")
  expect(onlyNeedsYou(Object.fromEntries(searchParams))).toBe(true)
  expect(onlyNeedsYou({})).toBe(false)
  expect(onlyNeedsYou({ needs: ["you", "x"] })).toBe(false)
})
