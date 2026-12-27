import { Fragment } from "react"

import { CARD } from "@/lib/strings/review"

/**
 * Untrusted markdown as React elements: headings, lists, quotes, code, bold and
 * links. There is no HTML and nothing is loaded: a tag stays text, an image is
 * its description, and a link stands beside the address it really goes to.
 */

const INLINE =
  /`([^`\n]{1,500})`|\*\*([^*\n]{1,500})\*\*|(!?)\[([^\]\n]{0,300})\]\(([^()\s]{1,1000})\)|(https:\/\/[^\s<>"')\]]{1,1000})/g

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
    const [whole, code, bold, image, words, target, bare] = match
    parts.push(text.slice(end, match.index))
    end = match.index + whole.length
    if (code) {
      parts.push(
        <code className="bg-muted rounded px-1 text-[0.9em] break-words">
          {code}
        </code>,
      )
    } else if (bold) parts.push(<strong>{bold}</strong>)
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
  | { kind: "list"; ordered: boolean; start: number; lines: string[] }

const FENCE = /^ {0,3}(```|~~~)/
const HEADING = /^#{1,6} +(.*)$/
const BULLET = /^\s{0,12}[-*+] +(.*)$/
const NUMBER = /^\s{0,12}(\d{1,6})[.)] +(.*)$/
const QUOTE = /^> ?(.*)$/

function blocksOf(text: string): Block[] {
  const blocks: Block[] = []
  let open: Block | null = null
  let fence: string | null = null
  const add = (block: Block) => {
    blocks.push(block)
    open = block
  }
  for (const line of text.split(/\r\n?|\n/)) {
    const mark = FENCE.exec(line)?.[1]
    if (fence) {
      if (mark === fence) {
        fence = null
        open = null
      } else open!.lines.push(line)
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
    const last = open as Block | null
    const heading = HEADING.exec(line)
    const bullet = BULLET.exec(line)
    const number = NUMBER.exec(line)
    const quote = QUOTE.exec(line)
    if (heading) {
      add({ kind: "heading", lines: [heading[1]!] })
      open = null
    } else if (bullet || number) {
      const ordered = !bullet
      const words = bullet ? bullet[1]! : number![2]!
      if (last?.kind === "list" && last.ordered === ordered) {
        last.lines.push(words)
      } else {
        add({
          kind: "list",
          ordered,
          start: Number(number?.[1] ?? 1),
          lines: [words],
        })
      }
    } else if (quote) {
      if (last?.kind === "quote") last.lines.push(quote[1]!)
      else add({ kind: "quote", lines: [quote[1]!] })
    } else if (last?.kind === "list") {
      last.lines[last.lines.length - 1] += `\n${line.trim()}`
    } else if (last?.kind === "text") last.lines.push(line)
    else add({ kind: "text", lines: [line] })
  }
  return blocks
}

const LINES = "break-words whitespace-pre-wrap"

export function Markdown({ text }: { text: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {blocksOf(text).map((block, index) => {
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
          case "list": {
            const items = block.lines.map((line, at) => (
              <li key={at} className={LINES}>
                <Inline text={line} />
              </li>
            ))
            return block.ordered ? (
              <ol key={index} start={block.start} className="list-decimal pl-6">
                {items}
              </ol>
            ) : (
              <ul key={index} className="list-disc pl-5">
                {items}
              </ul>
            )
          }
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
