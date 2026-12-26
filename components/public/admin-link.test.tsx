import { renderToStaticMarkup } from "react-dom/server"
import { expect, it, vi } from "vitest"

import { AdminLink } from "./admin-link"

let pathname = "/"
vi.mock("next/navigation", () => ({ usePathname: () => pathname }))

it("leads to the sign-in from the support home only", () => {
  pathname = "/"
  expect(renderToStaticMarkup(<AdminLink />)).toContain('href="/sign-in"')
  for (pathname of ["/about", "/acme/shop", "/legal/privacy"]) {
    expect(renderToStaticMarkup(<AdminLink />)).toBe("")
  }
})
