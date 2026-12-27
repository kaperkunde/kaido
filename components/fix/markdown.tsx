import { Fragment } from "react"

import { CARD } from "@/lib/strings/review"

/**
 * Untrusted markdown as React elements: headings, lists, tables, quotes, code,
 * bold, italic and links. There is no HTML and nothing is loaded: a tag stays text, an image is
 * its description, and a link stands beside the address it really goes to.
 */

const INLINE =
  /`([^`\n]{1,500})`|\*\*([^*\n]{1,500})\*\*|(!?)\[([^\]\n]{0,300})\]\(([^()\s]{1,1000})\)|(https:\/\/[^\s<>"')\]]{1,1000})|(?<![\w*])\*(?![\s*])([^*\n]{1,500})(?<!\s)\*(?![\w*])/g

function Address({ url }: { url: string }) {
  const at = URL.canParse(url) ? new URL(url) : null
  // Without what makes one address look like another.
  if (at?.protocol !== "https:" || at.username || at.password) {
    return <span className="break-all">{url}</span>
  }
  return (
    <a
      href={at.href}
      target="_blank"
      rel="noreferrer noopener nofollow"
      className="text-primary break-all underline"
    >
      {at.href}
    </a>
  )
}

function Inline({ text }: { text: string }) {
  const parts: React.ReactNode[] = []
  let end = 0
  for (const match of text.matchAll(INLINE)) {
    const [whole, code, bold, image, words, target, bare, italic] = match
    parts.push(text.slice(end, match.index))
    end = match.index + whole.length
    if (code) {
      parts.push(
        <code className="bg-muted rounded px-1 text-[0.9em] break-words">
          {code}
        </code>,
      )
    } else if (bold) parts.push(<strong>{bold}</strong>)
    else if (italic) parts.push(<em>{italic}</em>)
    else if (bare) {
      // A full stop after an address is the sentence's.
      const url = bare.replace(/[.,;:!?]+$/, "")
      end -= bare.length - url.length
      parts.push(<Address url={url} />)
    } else if (image) parts.push(CARD.image(words ?? ""))
    else {
      parts.push(
        <>
          {words && words !== target && `${words} `}
          {words && words !== target ? "(" : ""}
          <Address url={target!} />
          {words && words !== target ? ")" : ""}
        </>,
      )
    }
  }
  parts.push(text.slice(end))
  return parts.map((part, index) => <Fragment key={index}>{part}</Fragment>)
}

type Block =
  | { kind: "code" | "text" | "quote"; lines: string[] }
  | { kind: "heading"; lines: string[] }
  | { kind: "list"; items: Item[] }
  | { kind: "table"; head: string[]; rows: string[][] }

type Item = { indent: number; ordered: boolean; start: number; words: string }

const FENCE = /^ {0,3}(```|~~~)/
const HEADING = /^#{1,6} +(.*)$/
const ITEM = /^(\s{0,12})(?:[-*+]|(\d{1,6})[.)]) +(.*)$/
const QUOTE = /^> ?(.*)$/

/** More is no table: each row is drawn as wide as the first. */
const COLUMNS_MAX = 20

/** The cells of a table's line. */
const cellsOf = (line: string) =>
  line
    .trim()
    .replace(/^\||(?<!\\)\|$/g, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replaceAll("\\|", "|"))

/** The cells of a table's first line, if the line below it says it is one. */
function headOf(line: string, below: string | undefined): string[] | null {
  if (!line.includes("|") || !below?.includes("-")) return null
  const head = cellsOf(line)
  const rule = cellsOf(below)
  return head.length <= COLUMNS_MAX &&
    rule.length === head.length &&
    rule.every((cell) => /^:?-+:?$/.test(cell))
    ? head
    : null
}

function blocksOf(text: string): Block[] {
  const blocks: Block[] = []
  let open = null as Block | null
  let fence: string | null = null
  const add = (block: Block) => {
    blocks.push(block)
    open = block
  }
  const all = text.split(/\r\n?|\n/)
  for (let at = 0; at < all.length; at++) {
    const line = all[at]!
    const mark = FENCE.exec(line)?.[1]
    if (fence) {
      if (mark === fence) {
        fence = null
        open = null
      } else if (open?.kind === "code") open.lines.push(line)
      continue
    }
    if (mark) {
      fence = mark
      add({ kind: "code", lines: [] })
      continue
    }
    if (!line.trim()) {
      open = null
      continue
    }
    const last = open
    if (last?.kind === "table" && line.includes("|")) {
      last.rows.push(cellsOf(line))
      continue
    }
    const head = headOf(line, all[at + 1])
    if (head) {
      add({ kind: "table", head, rows: [] })
      at++
      continue
    }
    const heading = HEADING.exec(line)
    const item = ITEM.exec(line)
    const quote = QUOTE.exec(line)
    if (heading) {
      add({ kind: "heading", lines: [heading[1]!] })
      open = null
    } else if (item) {
      const [, space = "", number, words = ""] = item
      const next = {
        indent: space.replaceAll("\t", "    ").length,
        ordered: number !== undefined,
        start: Number(number ?? 1),
        words,
      }
      if (last?.kind === "list") last.items.push(next)
      else add({ kind: "list", items: [next] })
    } else if (quote) {
      if (last?.kind === "quote") last.lines.push(quote[1]!)
      else add({ kind: "quote", lines: [quote[1]!] })
    } else if (last?.kind === "list") {
      last.items.at(-1)!.words += `\n${line.trim()}`
    } else if (last?.kind === "text") last.lines.push(line)
    else add({ kind: "text", lines: [line] })
  }
  return blocks
}

const LINES = "break-words whitespace-pre-wrap"

/** A list, with what is further in as lists of its own. */
function List({ items }: { items: Item[] }) {
  const lists: { item: Item; inside: Item[] }[][] = []
  for (const item of items) {
    const list = lists.at(-1)
    const above = list?.at(-1)
    if (above && item.indent > above.item.indent + 1) above.inside.push(item)
    else if (above?.item.ordered === item.ordered) {
      list!.push({ item, inside: [] })
    } else lists.push([{ item, inside: [] }])
  }
  return lists.map((list, index) => {
    const rows = list.map(({ item, inside }, at) => (
      <li key={at} className={LINES}>
        <Inline text={item.words} />
        {inside.length > 0 && <List items={inside} />}
      </li>
    ))
    const { ordered, start } = list[0]!.item
    return ordered ? (
      <ol key={index} start={start} className="list-decimal pl-6">
        {rows}
      </ol>
    ) : (
      <ul key={index} className="list-disc pl-5">
        {rows}
      </ul>
    )
  })
}

/** It scrolls by itself where it is wider than the card. */
function Grid({ head, rows }: { head: string[]; rows: string[][] }) {
  const cell = "border-border min-w-24 border px-2 py-1 text-left align-top"
  return (
    <div className="overflow-x-auto">
      <table className="border-collapse">
        <thead>
          <tr>
            {head.map((words, index) => (
              <th key={index} scope="col" className={`${cell} font-semibold`}>
                <Inline text={words} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, at) => (
            <tr key={at}>
              {head.map((_, index) => (
                <td key={index} className={cell}>
                  <Inline text={row[index] ?? ""} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function Markdown({ text }: { text: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {blocksOf(text).map((block, index) => {
        if (block.kind === "list")
          return <List key={index} items={block.items} />
        if (block.kind === "table") return <Grid key={index} {...block} />
        const words = block.lines.join("\n")
        switch (block.kind) {
          case "code":
            return (
              <pre
                key={index}
                className="bg-muted overflow-x-auto rounded-lg p-2 text-xs"
              >
                <code>{words}</code>
              </pre>
            )
          case "heading":
            // No heading of the page: these are somebody else's words.
            return (
              <p key={index} className="font-semibold break-words">
                <Inline text={words} />
              </p>
            )
          case "quote":
            return (
              <blockquote
                key={index}
                className={`border-border text-muted-foreground border-l-2 pl-3 ${LINES}`}
              >
                <Inline text={words} />
              </blockquote>
            )
          default:
            return (
              <p key={index} className={LINES}>
                <Inline text={words} />
              </p>
            )
        }
      })}
    </div>
  )
}
