import { renderToStaticMarkup } from "react-dom/server"
import { expect, it, vi } from "vitest"

import { PCP } from "@/lib/strings/pcp"

import { ToolCallCard } from "./tool-call-card"

vi.mock("@kaperkunde/ui/button", () => ({ Button: "button" }))
vi.mock("@/lib/actions/pcp", () => ({}))
vi.mock("next/navigation", () => ({ useRouter: () => ({}) }))

const call = {
  id: "c1",
  tool: "docs/find",
  tier: "read",
  args: "<b>x</b>",
  why: "[Press yes](https://example.org)",
  pcpUrl: null,
  eachTime: null,
  private: true,
}

it("shows the fixer's words as plain text", () => {
  const html = renderToStaticMarkup(<ToolCallCard call={call} />)
  expect(html).toContain("&lt;b&gt;x&lt;/b&gt;")
  expect(html).toContain(call.why)
  expect(html).not.toContain("<a ")
  expect(html).toContain(PCP.once)
})

it("links to PCP where its owner is asked, also on this machine", () => {
  const pcpUrl = "http://localhost:4000/permissions/1"
  const html = renderToStaticMarkup(<ToolCallCard call={{ ...call, pcpUrl }} />)
  expect(html).toContain(`href="${pcpUrl}"`)
  expect(html).not.toContain(PCP.once)
})

it("says what a yes for good covers, and offers none where each call asks", () => {
  const html = renderToStaticMarkup(<ToolCallCard call={call} />)
  expect(html).toContain(PCP.always)
  expect(html).toContain(PCP.alwaysThen)
  for (const eachTime of ["destructive", "anonymous", "unknown"] as const) {
    const once = renderToStaticMarkup(
      <ToolCallCard call={{ ...call, eachTime }} />,
    )
    expect(once).not.toContain(PCP.always)
    expect(once).toContain(PCP.eachTime[eachTime])
    expect(once).toContain(PCP.once)
  }
})

it("says when the answer could become public", () => {
  const card = (hidden: boolean | null) =>
    renderToStaticMarkup(<ToolCallCard call={{ ...call, private: hidden }} />)
  expect(card(false)).toContain(PCP.publicRepo)
  expect(card(null)).toContain(PCP.maybePublicRepo)
  expect(card(true)).not.toContain(PCP.publicRepo)
  expect(card(true)).not.toContain(PCP.maybePublicRepo)
})
