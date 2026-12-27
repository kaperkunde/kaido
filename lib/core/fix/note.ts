import { scrub } from "./scrub"

/**
 * What a session that pushed a change tells the person who merges it. The
 * session has read public text, so this is shown and never obeyed: it has no
 * effect on the run and is not put in a prompt.
 */

export const NOTE_MARK = "KAIDO-NOTE"
const NOTE_MAX = 2000
const CUT = "\n[cut short]"
const WIDTH = 100

const IN_COMMIT =
  "Put the same in the commit message, without its first line. In the commit message, leave out @names, issue numbers, links, addresses and anything copied from a report."
/** The note of a confidential issue's fix is for Kaido alone. */
const NOT_IN_COMMIT = "Put it nowhere else: not in the commit message either."

export const noteRules = (confidential = false) =>
  [
    `- When you have pushed a change, make your last message a short note for whoever merges it, in plain text like this, with nothing before it. ${confidential ? NOT_IN_COMMIT : IN_COMMIT}`,
    NOTE_MARK,
    "What: what changes for users, in plain words.",
    "Checked: how you checked it.",
    "Cause: what you found and did.",
    "Different: what you did otherwise than the report, and why.",
    "Could break: what may change for users of this code.",
    "Not checked: what you could not.",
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
  return note.length > NOTE_MAX
    ? `${upTo(note, NOTE_MAX - CUT.length).trimEnd()}${CUT}`
    : note
}

/** The first `max` characters, not ending in half of one. */
const upTo = (text: string, max: number) =>
  text.slice(0, max).replace(/[\uD800-\uDBFF]$/, "")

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
