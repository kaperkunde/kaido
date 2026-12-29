import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import { UI } from "@/lib/strings/review"

import { Composer, MODES } from "./composer"

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }) }))
// The package imports "next/link" without its extension, which Node refuses.
vi.mock("@kaperkunde/ui/button", () => ({
  Button: (props: React.ComponentProps<"button">) => <button {...props} />,
}))
vi.mock("@/lib/actions/review", () => ({
  addNoteAction: vi.fn(),
  replyToWatchersAction: vi.fn(),
}))

describe("the box for a note or a reply", () => {
  it("keeps to the team unless the reply is chosen", () => {
    const html = renderToStaticMarkup(<Composer number={7} />)
    expect(html).toContain(UI.teamOnly)
    expect(html).not.toContain(UI.sentNow)
  })

  it("leaves comments to the card", () => {
    expect(Object.keys(MODES)).toEqual(["note", "reply"])
  })
})
