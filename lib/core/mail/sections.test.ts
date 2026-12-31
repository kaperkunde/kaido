import { renderEmail, type EmailTheme } from "@kaperkunde/mail/template"
import { describe, expect, it } from "vitest"

import { renderMail } from "./sections"

const color = "#111111"
const theme: EmailTheme = {
  name: "Kaido",
  siteUrl: "https://kaido.example",
  colors: {
    page: color,
    card: color,
    border: color,
    heading: color,
    text: color,
    muted: color,
    primary: color,
    onPrimary: color,
  },
}
const content = {
  heading: "Today",
  paragraphs: ["Since Monday."],
  cta: { text: "Open", url: "https://kaido.example/overview" },
  reason: "You asked for it.",
}
const url = "https://kaido.example/issues/1?a=1&b=2"

describe("a mail with sections", () => {
  const { html, text } = renderMail(
    {
      ...content,
      sections: [
        { heading: "Acme" },
        { figures: [{ label: "Need you", value: 3, url }] },
        {
          title: "New",
          rows: [{ text: "<b>$& cart</b>", detail: "Triage", url }],
        },
      ],
    },
    theme,
  )

  it("has them as links between the text and the button", () => {
    const order = [
      "Since Monday.</p>",
      ">Acme<",
      ">Need you<",
      ">New<",
      ">Open<",
    ]
    const places = order.map((part) => html.indexOf(part))
    expect(places).not.toContain(-1)
    expect(places).toEqual([...places].sort((a, b) => a - b))
    expect(
      html.split('href="https://kaido.example/issues/1?a=1&amp;b=2"'),
    ).toHaveLength(3)
    expect(html).not.toContain("[[sections]]")
  })

  it("escapes what a title says", () => {
    expect(html).toContain("&lt;b&gt;$&amp; cart&lt;/b&gt;")
    expect(html).not.toContain("<b>")
  })

  it("says the same as plain text, with the addresses", () => {
    expect(text).toContain(
      `Since Monday.\n\n== Acme ==\n\nNeed you: 3\n\nNew\n- <b>$& cart</b> (Triage)\n  ${url}\n\nOpen: `,
    )
  })
})

it("without sections is what the shared template makes of it", () => {
  expect(renderMail(content, theme)).toEqual(renderEmail(content, theme))
})
