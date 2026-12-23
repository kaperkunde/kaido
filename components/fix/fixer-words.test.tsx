import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { ABANDON } from "@/lib/strings/fix"

import { FixerNote } from "./fixer-words"

const html = (note: string) =>
  renderToStaticMarkup(<FixerNote note={note} step="fix" question />)

describe("what the fixer asks", () => {
  it("keeps its lines", () => {
    const shown = html("A) a toggle\nB) both\nWhich one?")
    expect(shown).toContain("A) a toggle\nB) both\nWhich one?")
    expect(shown).toContain("whitespace-pre-wrap")
    expect(shown).not.toContain("<details")
  })

  it("opens a long note in place and shows the question anyway", () => {
    const shown = html(`${"A finding.\n".repeat(100)}Which one, A or B?`)
    expect(shown).toContain(ABANDON.whole)
    const after = shown.split("</details>")[1]!
    expect(after).toContain("Which one, A or B?")
    expect(after).not.toContain("A finding.")
  })
})
