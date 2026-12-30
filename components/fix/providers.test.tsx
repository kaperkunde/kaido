import { renderToStaticMarkup } from "react-dom/server"
import { expect, it, vi } from "vitest"

import { FIXERS } from "@/lib/strings/fixers"

import { ConnectRequest } from "./connect-request"
import { Providers } from "./providers"

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }) }))
vi.mock("@/lib/actions/fix", () => ({}))
vi.mock("@kaperkunde/ui/button", () => ({
  Button: (props: React.ComponentProps<"button">) => <button {...props} />,
}))

it("shows a proposal's address as it is and asks only for the token", () => {
  const url = "https://sessions.example.org/mcp"
  const show = (
    proposals: React.ComponentProps<typeof Providers>["proposals"],
  ) =>
    renderToStaticMarkup(
      <Providers providers={[]} proposals={proposals} choice="automatic" />,
    )
  const html = show([
    {
      id: "p",
      url,
      provider: null,
      proposedBy: "Sam",
      throughAgent: true,
      problem: "unreachable",
    },
  ])
  const card = html.slice(html.indexOf("<li"), html.indexOf("</li>"))
  expect(card).toContain(`>${url}</p>`)
  expect(card).toContain("Proposed by an agent of Sam")
  expect(card).toContain(FIXERS.problems.unreachable)
  expect(card).toContain('type="password"')
  expect(card).not.toContain('type="url"')
  expect(show([])).not.toContain(FIXERS.proposedTitle)
})

it("answers one request on a page of its own, turned off at first", () => {
  const request = {
    id: "p",
    url: "https://sessions.example.org/mcp",
    provider: null,
    proposedBy: "Sam",
    throughAgent: true,
    problem: null,
  }
  const show = (proposal: typeof request | null) =>
    renderToStaticMarkup(<ConnectRequest proposal={proposal} />)
  const html = show(request)
  expect(html).toContain(request.url)
  expect(html).toContain('type="password"')
  expect(html).toContain(FIXERS.staged)
  // One that is connected keeps its settings: they are not asked for.
  const again = renderToStaticMarkup(
    <ConnectRequest proposal={{ ...request, provider: "x" }} />,
  )
  expect(again).toContain(FIXERS.reconnects)
  expect(again).not.toContain(FIXERS.use)
  expect(show(null)).toContain(FIXERS.request.over)
  expect(show(null)).not.toContain("<form")
})
