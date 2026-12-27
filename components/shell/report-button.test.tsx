import { renderToStaticMarkup } from "react-dom/server"
import { expect, it, vi } from "vitest"

import { ReportButton } from "./report-button"

let pathname = "/overview"
vi.mock("next/navigation", () => ({ usePathname: () => pathname }))

it("leads to the form from every page but the form", () => {
  for (pathname of ["/overview", "/issues/new", "/settings/fixer"]) {
    const html = renderToStaticMarkup(<ReportButton />)
    expect(html).toContain('href="/issues/new/kaido"')
    expect(html).toContain('aria-label="Report a problem with Kaido"')
  }
  pathname = "/issues/new/kaido"
  expect(renderToStaticMarkup(<ReportButton />)).toBe("")
})
