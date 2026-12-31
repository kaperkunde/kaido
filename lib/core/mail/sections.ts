import {
  escapeHtml,
  renderEmail,
  type EmailContent,
  type EmailTheme,
  type RenderedEmail,
} from "@kaperkunde/mail/template"

import type { MailSection } from "@/lib/core/contracts/seams"

/**
 * Lists and numbers with links, which the template of @kaperkunde/mail cannot
 * draw: they are put after its paragraphs, in the place of one that marks it.
 */

const PLACE = "[[sections]]"
const PLACE_HTML = /<p [^>]*>\[\[sections\]\]<\/p>/

type Titled = Exclude<MailSection, { heading: string }>

function sectionHtml(section: MailSection, { colors }: EmailTheme): string {
  const text = escapeHtml
  if ("heading" in section) {
    return `<h2 style="margin:32px 0 12px;padding:24px 0 0;border-top:1px solid ${colors.border};font-size:18px;line-height:1.4;color:${colors.heading};">${text(section.heading)}</h2>`
  }
  const title = section.title
    ? `<h3 style="margin:24px 0 4px;font-size:15px;line-height:1.4;color:${colors.heading};">${text(section.title)}</h3>`
    : ""
  // Each is one link and at least 44 px high, for a thumb.
  const parts =
    "figures" in section
      ? section.figures.map(
          ({ label, value, url }) =>
            `<a href="${text(url)}" style="display:inline-block;margin:0 24px 8px 0;text-decoration:none;color:${colors.heading};"><span style="font-size:24px;line-height:1.3;font-weight:600;">${value}</span><br /><span style="font-size:13px;line-height:1.4;color:${colors.muted};text-decoration:underline;">${text(label)}</span></a>`,
        )
      : section.rows.map(
          ({ text: line, detail, url }) =>
            `<a href="${text(url)}" style="display:block;padding:${detail ? 6 : 11}px 0;text-decoration:none;color:${colors.heading};word-break:break-word;"><span style="font-size:15px;line-height:1.5;text-decoration:underline;">${text(line)}</span>${detail ? `<br /><span style="font-size:13px;line-height:1.4;color:${colors.muted};">${text(detail)}</span>` : ""}</a>`,
        )
  return `${title}<div>${parts.join("\n")}</div>`
}

const linesOf = (section: Titled): string[] =>
  "figures" in section
    ? section.figures.map(({ label, value }) => `${label}: ${value}`)
    : section.rows.flatMap(({ text, detail, url }) => [
        `- ${text}${detail ? ` (${detail})` : ""}`,
        `  ${url}`,
      ])

const sectionText = (section: MailSection): string =>
  "heading" in section
    ? `== ${section.heading} ==`
    : [...(section.title ? [section.title] : []), ...linesOf(section)].join(
        "\n",
      )

export function renderMail(
  {
    sections = [],
    ...content
  }: EmailContent & { sections?: readonly MailSection[] },
  theme: EmailTheme,
): RenderedEmail {
  if (sections.length === 0) return renderEmail(content, theme)
  const { html, text } = renderEmail(
    {
      ...content,
      paragraphs: [...content.paragraphs, PLACE],
      preheader:
        content.preheader ??
        (content.paragraphs.length > 0 ? undefined : content.heading),
    },
    theme,
  )
  // Functions, as a "$" in a title means something in a replacement.
  return {
    html: html.replace(PLACE_HTML, () =>
      sections.map((one) => sectionHtml(one, theme)).join("\n"),
    ),
    text: text.replace(PLACE, () => sections.map(sectionText).join("\n\n")),
  }
}
