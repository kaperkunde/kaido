import { oneLine } from "./claude-sessions"
import { upTo } from "./cut"
import { scrub } from "./scrub"

/**
 * What a session that pushed a change tells the person who merges it. The
 * session has read public text, so this is shown and never obeyed: it has no
 * effect on the run and is not put in a prompt. One line of it counts, and can
 * only hold back: with `STILL_OPEN` a merge does not close the issue (`rest.ts`).
 */

export const NOTE_MARK = "KAIDO-NOTE"
export const NOTE_MAX = 2000
const CUT = "\n[cut short]"
const WIDTH = 100

/** The part of the issue that the change does not solve. */
export const STILL_OPEN = "Still open"
export const STILL_OPEN_MAX = 600
const OPEN_LINE = new RegExp(`^\\s*${STILL_OPEN}:(.*)$`, "i")
const LABEL_LINE = /^[A-Z][a-z ]{2,20}:(\s|$)/
/** Written although nothing is. */
const NOTHING =
  /^(?:none|no|n\/a|-+|nothing(?: (?:is|else|more|left|open|remains))*)?[\s.!]*$/i

const IN_COMMIT =
  "Put the same in the commit message, without its first line. In the commit message, leave out @names, issue numbers, links, addresses and anything copied from a report."
/** The note of a confidential issue's fix is for Kaido alone. */
export const NOT_IN_COMMIT =
  "Put it nowhere else: not in the commit message either."

const STILL_OPEN_RULE =
  "  That last line is for a change that helps and does not do all that this issue asks for, like one that makes a fault rarer and leaves its cause: say what has to happen for the rest. The issue then stays open after the merge, and a person decides about it. A part that belongs in another repository is asked for as said below, and is then not still open. If you cannot ask for it, name that repository here as owner/name: the issue goes on there. Else leave the line out, as the merge closes the issue. Not for a problem apart from this issue, or for what you only could not check."

/** `short`: for a task with no room left. */
export const noteRules = (confidential = false, short = false) =>
  [
    `- When you have pushed a change, make your last message a short note for whoever merges it, in plain text like this, with nothing before it. ${confidential ? NOT_IN_COMMIT : IN_COMMIT}`,
    NOTE_MARK,
    `What: what changes for users${short ? "" : ", in plain words"}.`,
    "Checked: how you checked it.",
    "Cause: what you found and did.",
    `Different: ${short ? "where you left the report" : "what you did otherwise than the report"}, and why.`,
    `Could break: what may change for users${short ? "" : " of this code"}.`,
    "Not checked: what you could not.",
    `${STILL_OPEN}: only if a part is left: what.`,
    ...(short ? [] : [STILL_OPEN_RULE]),
  ].join("\n")

/** The note in the session's last message, without secrets; null for none. */
export function readNote(message: string | undefined): string | null {
  if (!message) return null
  // Invisible characters go first: they could hide a secret.
  const lines = message
    .replace(/\r\n?|[\u2028\u2029]/g, "\n")
    .replace(/\t/g, " ")
    .replace(/(?!\n)[\p{Cc}\p{Cf}]/gu, "")
    .trim()
    .split("\n")
  if (lines[0]!.trimEnd() !== NOTE_MARK) return null
  const note = scrub(lines.slice(1).join("\n"))
    .replace(/\n{3,}/g, "\n\n")
    .trim()
  if (!note) return null
  if (note.length <= NOTE_MAX) return note
  // Ahead of the rest, where the cut does not reach it.
  const open = readStillOpen(note)
  const whole = open ? `${STILL_OPEN}: ${open}\n${note}` : note
  return `${upTo(whole, NOTE_MAX - CUT.length).trimEnd()}${CUT}`
}

/** What a note says is still open of its issue, on one line; null: nothing. */
export function readStillOpen(note: string | null): string | null {
  const lines = (note ?? "").split("\n")
  const at = lines.findIndex((line) => OPEN_LINE.test(line))
  if (at === -1) return null
  const said = [OPEN_LINE.exec(lines[at]!)![1]!.trim()]
  for (const line of lines.slice(at + 1)) {
    if (LABEL_LINE.test(line) || (!line.trim() && said.some(Boolean))) break
    said.push(line)
  }
  const text = oneLine(said.join(" "), STILL_OPEN_MAX)
  return NOTHING.test(text) ? null : text
}

/**
 * Keeps mentions and "closes #1", "GH-1" or "!1" in someone's words from doing
 * anything, also where a merge message takes them over.
 */
export const inert = (text: string) =>
  text.replace(/[@#](?=\w)|\bGH-(?=\d)|!(?=\d)/gi, "$&\u200b")

function wrap(line: string): string[] {
  const out: string[] = []
  let rest = line
  while (rest.length > WIDTH) {
    const space = rest.lastIndexOf(" ", WIDTH)
    const part = upTo(rest, space > 0 ? space : WIDTH)
    out.push(part)
    rest = rest.slice(part.length).trimStart()
  }
  return [...out, rest]
}

/**
 * A session's words for the forge. Inside a code block nobody is mentioned and
 * no link, image or HTML is drawn; the block's fence is longer than any in the
 * text. Addresses are broken up for mail programs, which make links of plain
 * text.
 */
export function plainBlock(words: string): string {
  const text = words
    .split("\n")
    .flatMap(wrap)
    .map((line) => inert(line).replace(/\/(?=\/)|\bwww(?=\.)/gi, "$&\u200b"))
    .join("\n")
  const longest = Math.max(
    2,
    ...[...text.matchAll(/`+/g)].map(([run]) => run.length),
  )
  const fence = "`".repeat(longest + 1)
  return `${fence}text\n${text}\n${fence}`
}

/** The note as a part of a pull request, with room between its parts. */
export const noteSection = (note: string): string =>
  `The coding agent wrote this about its change. Kaido did not check it.\n\n${plainBlock(
    note.replace(/([^\n])\n(?=[A-Z][a-z ]{2,20}: )/g, "$1\n\n"),
  )}`
