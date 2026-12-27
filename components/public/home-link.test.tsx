import { renderToStaticMarkup } from "react-dom/server"
import { expect, it, vi } from "vitest"

// The package imports "next/link" without its extension, which Node refuses.
vi.mock("@kaperkunde/ui/button", () => ({ buttonVariants: () => "" }))

import { HomeLink } from "./home-link"

it("leads to the sign-in, or home for who is signed in", () => {
  for (const [who, href] of [
    [null, "/sign-in"],
    ["admin", "/overview"],
    ["reporter", "/my-issues"],
  ] as const) {
    expect(renderToStaticMarkup(<HomeLink who={who} />)).toContain(
      `href="${href}"`,
    )
  }
})
