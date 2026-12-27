import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { Markdown } from "./markdown"

const html = (text: string) => renderToStaticMarkup(<Markdown text={text} />)

describe("untrusted markdown", () => {
  it("draws headings, lists, quotes, code and bold", () => {
    const shown = html(
      "# Found\n\nIt is **slow**.\nTwice.\n\n- one\n- two\n  more\n\n3. three\n\n> said\n\n```ts\nconst a = **1**\n```\nUse `x`.",
    )
    expect(shown).toMatch(/<p[^>]*font-semibold[^>]*>Found<\/p>/)
    expect(shown).toContain("It is <strong>slow</strong>.\nTwice.")
    expect(shown).toMatch(/<ul[^>]*><li[^>]*>one<\/li><li[^>]*>two\nmore</)
    expect(shown).toContain('start="3"')
    expect(shown).toContain("said</blockquote>")
    expect(shown).toContain("<code>const a = **1**</code>")
    expect(shown).toMatch(/<code class="[^"]*">x<\/code>/)
  })

  it("draws tables, with what a row lacks left empty", () => {
    const shown = html(
      "Seen:\n| Name | Is **it** |\n|:--|--:|\n| a \\| b | <b>x</b> |\n| c |\n\nEnd | of it",
    )
    expect(shown.match(/<th /g)).toHaveLength(2)
    expect(shown).toContain("Is <strong>it</strong></th>")
    expect(shown).toContain(">a | b</td>")
    expect(shown).toContain("&lt;b&gt;x&lt;/b&gt;</td>")
    expect(shown.match(/<td /g)).toHaveLength(4)
    expect(shown).toMatch(/<p[^>]*>End \| of it<\/p>/)
    // Rows times columns could be endless.
    expect(html(`${"|a".repeat(21)}|\n${"|-".repeat(21)}|`)).not.toContain(
      "<table",
    )
  })

  it("draws italic, and leaves a lone or inner star", () => {
    expect(html("So *very* slow, (*not* **now**).")).toContain(
      "So <em>very</em> slow, (<em>not</em> <strong>now</strong>).",
    )
    expect(html("2*3*4 and 5 * 6 * 7")).not.toContain("<em>")
  })

  it("draws a list inside a list, back out again", () => {
    const shown = html("1. one\n   - a\n     - deep\n   - b\n2. two").replace(
      / (class|start)="[^"]*"/g,
      "",
    )
    expect(shown).toContain(
      "<ol><li>one<ul><li>a<ul><li>deep</li></ul></li><li>b</li></ul></li><li>two</li></ol>",
    )
  })

  it("keeps HTML as text and loads nothing", () => {
    const shown = html(
      '<img src="https://evil.example/a.png"> <script>x</script>\n![who](https://evil.example/b.png)',
    )
    expect(shown).not.toMatch(/<(img|script)/)
    expect(shown).toContain("&lt;script&gt;")
    expect(shown).toContain("[image: who]")
    expect(shown).not.toContain("b.png")
  })

  it("shows where a link really goes, and makes one of https only", () => {
    const shown = html(
      "[https://good.example](https://evil.example/x) [a](javascript:alert(1)) [b](http://plain.example) [c](https://good.example@evil.example/)",
    )
    expect(shown).toMatch(
      /https:\/\/good\.example \(<a href="https:\/\/evil\.example\/x"[^>]*>https:\/\/evil\.example\/x<\/a>\)/,
    )
    expect(shown.match(/<a /g)).toHaveLength(1)
    expect(html("See https://a.example/b.")).toMatch(/b<\/a>\./)
  })

  it("takes a long line of marks in no time", () => {
    const start = performance.now()
    for (const mark of [
      "[",
      "**",
      "`",
      "![](",
      "https://",
      "> ",
      "- ",
      "*",
      "*a ",
      "|",
      "|-\n",
      " - a\n",
    ]) {
      html(mark.repeat(20_000))
    }
    expect(performance.now() - start).toBeLessThan(5000)
  })
})
