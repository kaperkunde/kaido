import { renderToStaticMarkup } from "react-dom/server"
import { expect, it, vi } from "vitest"

import { ToolsRequest } from "./requests"

// Their links need Next's bundler.
vi.mock("next/link", () => ({ default: () => null }))
vi.mock("@kaperkunde/ui/button", () => ({ Button: () => null }))
vi.mock("next/navigation", () => ({ useRouter: () => ({}) }))
vi.mock("@/lib/actions/pcp", () => ({}))

it("shows which app it is, and what would not show in a name", () => {
  const html = renderToStaticMarkup(
    <ToolsRequest
      asked={{
        proposal: "p1",
        proposedBy: "Sam",
        throughAgent: true,
        apps: [
          {
            slug: "blog-2",
            name: "Shop\u200b",
            enabled: false,
            private: true,
            tools: [{ tool: "docs/\u202efind\u0007", tier: "read" }],
          },
        ],
      }}
    />,
  )
  expect(html).toContain("blog-2")
  expect(html).toContain("Shop\\u200b<")
  expect(html).toContain("docs/\\u202efind\\u0007<")
})
