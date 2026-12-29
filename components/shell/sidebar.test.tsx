import { renderToStaticMarkup } from "react-dom/server"
import { expect, it, vi } from "vitest"

import { Sidebar } from "./sidebar"

vi.mock("next/navigation", () => ({ usePathname: () => "/overview" }))
vi.mock("@/lib/actions/session", () => ({ signOut: () => {} }))
vi.mock("./org-switcher", () => ({ OrgSwitcher: () => null }))

const shown = (pulls: number) =>
  renderToStaticMarkup(
    <Sidebar
      orgs={[]}
      org={null}
      adminName="Sam"
      waiting={{ issues: 0, pulls }}
      host="kaido.example"
      version="0.1"
    />,
  )

it("leads to the form for a problem with Kaido", () => {
  expect(shown(0)).toContain('href="/issues/new/kaido"')
})

it("leads from the number of pull requests to just those", () => {
  const html = shown(25)
  expect(html).toContain('href="/pull-requests"')
  expect(html).toMatch(
    /<a(?=[^>]* href="\/pull-requests\?needs=you")(?=[^>]*aria-label="Pull requests: 25 need you")/,
  )
  expect(shown(0)).not.toContain("needs=you")
})
