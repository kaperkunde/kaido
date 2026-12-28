import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { Words, worthCutting } from "./words"

const html = (text: string, lines?: 3 | 4) =>
  renderToStaticMarkup(<Words text={text} lines={lines} />)

describe("somebody else's words", () => {
  it("are cut only where that hides more than the button takes", () => {
    expect([1, 4, 5, 6, 7, 20].map((whole) => worthCutting(whole, 4))).toEqual([
      false,
      false,
      false,
      false,
      true,
      true,
    ])
  })

  it("show whole and without a button when short or barely longer", () => {
    for (const text of ["Short.", "word ".repeat(40), "word ".repeat(58)]) {
      expect(html(text)).toContain(text)
      expect(html(text)).not.toMatch(/<button|line-clamp/)
    }
  })

  it("are cut, with a button, when long", () => {
    const long = html("word ".repeat(200))
    expect(long).toContain("line-clamp-4")
    expect(long).toMatch(/<button[^>]*aria-expanded="false"[^>]*>More</)
    expect(html("word ".repeat(55), 3)).toContain("line-clamp-3")
  })
})
