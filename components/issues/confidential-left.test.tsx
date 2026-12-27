import { renderToStaticMarkup } from "react-dom/server"
import { expect, it } from "vitest"

import { ConfidentialLeft } from "./confidential-left"

const show = (left: { text: string; url: string | null }[]) =>
  renderToStaticMarkup(<ConfidentialLeft left={left} />)

it("names what is outside, and links only to web pages", () => {
  expect(show([])).toBe("")
  const html = show([
    { text: "Issue 4 <b>", url: "https://forge.example/4" },
    { text: "Pull request 9", url: "javascript:alert(1)" },
  ])
  expect(html).toContain('href="https://forge.example/4"')
  expect(html).toContain("Issue 4 &lt;b&gt;")
  expect(html).toContain("Pull request 9")
  expect(html).not.toContain("javascript:")
})
