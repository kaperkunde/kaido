import { renderToStaticMarkup } from "react-dom/server"
import { expect, it, vi } from "vitest"

import { HISTORY } from "@/lib/strings/rules"

import { RuleHistoryList } from "./rule-history"

vi.mock("@/lib/actions/rules", () => ({}))
vi.mock("@kaperkunde/ui/button", () => ({
  Button: (props: React.ComponentProps<"button">) => <button {...props} />,
}))

type First = React.ComponentProps<typeof RuleHistoryList>["first"]
const change: First["changes"][number] = {
  id: "c1",
  at: "2027-01-01T00:00:00.000Z",
  kind: "triage",
  app: null,
  repository: null,
  by: "Ada",
  viaMcp: true,
  client: "<b>Agent</b>",
  before: "Old.",
  after: "New.",
  undoOf: null,
  inForce: true,
  canUndo: true,
}
const show = (changes: First["changes"], next: string | null = null) =>
  renderToStaticMarkup(
    <RuleHistoryList first={{ changes, next }} of={{ kind: "triage" }} />,
  )

it("says who made a change and offers the text from before", () => {
  const html = show([change])
  expect(html).toContain("Ada, through &lt;b&gt;Agent&lt;/b&gt;")
  expect(html).toContain("Old.")
  expect(html).toContain("New.")
  expect(html).toContain(`>${HISTORY.undo}</button>`)
  expect(html).not.toContain(HISTORY.older)
})

it("says when more than the one change goes, or nothing would", () => {
  expect(show([{ ...change, inForce: false }], "c1")).toContain(HISTORY.putBack)
  expect(show([{ ...change, canUndo: false }])).not.toContain("<button")
  expect(show([])).toContain(HISTORY.none)
})
