import { renderToStaticMarkup } from "react-dom/server"
import { expect, it, vi } from "vitest"

// The package imports "next/link" without its extension, which Node refuses.
vi.mock("@kaperkunde/ui/button", () => ({ buttonVariants: () => "" }))

import { HomeLinks } from "./home-link"

it("leads to the sign-in, or home for who is signed in", () => {
  for (const [admin, reporter, hrefs] of [
    [false, false, ["/sign-in"]],
    [true, false, ["/overview"]],
    [false, true, ["/my-issues"]],
    [true, true, ["/my-issues", "/overview"]],
  ] as const) {
    const html = renderToStaticMarkup(
      <HomeLinks admin={admin} reporter={reporter} />,
    )
    expect([...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1])).toEqual(
      hrefs,
    )
  }
})
