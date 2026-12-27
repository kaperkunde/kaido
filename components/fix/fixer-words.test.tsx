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

  it("opens a long note in place, whole and once", () => {
    const shown = html(`${"A finding.\n".repeat(100)}Which one, A or B?`)
    expect(shown).toContain(ABANDON.whole)
    expect(shown.split("Which one, A or B?")).toHaveLength(2)
    expect(shown.split("</details>")[1]).not.toContain("Which one")
  })
})
