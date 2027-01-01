import {
  countSentences,
  firstSentences,
  summaryProblem,
  WORDS_MAX,
} from "@/lib/core/cards/words"
import { TRY_AGAIN } from "@/lib/strings/state"

import { oneLine } from "./claude-sessions"
import { upTo } from "./cut"
import { scrub } from "./scrub"

/**
 * What a session that pushed a change tells the person who merges it. The
 * session has read public text, so this is shown and never obeyed: it has no
 * effect on the run and is not put in a prompt. One answer in it counts: after a
 * yes to `PART_LEFT` a merge does not close the issue (`rest.ts`). `STILL_OPEN`
 * says what is left, and `BY_HAND` that only a person can do it, and how.
 */

export const NOTE_MARK = "KAIDO-NOTE"
export const NOTE_MAX = 2000
const CUT = "\n[cut short]"
const WIDTH = 100

/** Yes or no: is a part of the issue left? Apart from the words about it. */
export const PART_LEFT = "Part left"
const LEFT_LINE = new RegExp(
  `^\\s*${PART_LEFT}:\\s*(yes|no)\\b[\\s.,;:\u2013\u2014-]*(.*)$`,
  "i",
)

/** The part of the issue that the change does not solve. */
export const STILL_OPEN = "Still open"
export const STILL_OPEN_MAX = 600
const OPEN_LINE = new RegExp(`^\\s*${STILL_OPEN}:(.*)$`, "i")

/** The steps, where a person has to do all that is left. */
export const BY_HAND = "By hand"
export const BY_HAND_MAX = 600
const HAND_LINE = new RegExp(`^\\s*${BY_HAND}:(.*)$`, "i")
/** A step can look like a label, so only these end the steps. */
const NOTE_LABEL =
  /^\s*(?:Protected|What|Checked|Cause|Different|Could break|Not checked|Part left|Still open):/i

const LABEL_LINE = /^[A-Z][a-z ]{2,20}:(\s|$)/
/** Written although nothing is, in a note without the yes or no. */
const NOTHING =
  /^(?:none|no|n\/a|-+|nothing(?: (?:is|else|more|left|open|remains))*)?[\s.!]*$/i
/** The same, ahead of words about something else. */
const NOTHING_OF_IT =
  /^(?:nothing|none|no part)(?: (?:is|else|more|left|open|remains))* (?:of|in|from) (?:this|the) issue(?: (?:is|still|left|open|remains))*(?:[.!](?:\s|$)|$)/i

const IN_COMMIT =
  "Put the same in the commit message, without its first line. There, leave out @names, issue numbers, links, addresses and words of a report."
/** The note of a confidential issue's fix is for Kaido alone. */
export const NOT_IN_COMMIT =
  "Put it nowhere else: not in the commit message either."

/** Also a topic (`topics.ts`). */
export const STILL_OPEN_RULE = `  Always answer ${PART_LEFT}: does your change leave out something that this issue asks for? With no, the merge closes the issue. With yes, it stays open after the merge, and a person is asked about the rest with the first sentence of ${STILL_OPEN}: make that short and plain, like "The list on phones is still unsorted." A problem apart from this issue, or what you only could not check, is no part of it: a separate problem goes under KAIDO-ISSUE. A part that belongs in another repository is asked for with KAIDO-CHANGE, and is then not left. If you cannot ask for it, answer yes and name that repository there as owner/name: the issue goes on there.
  Can only a person do all that is left, like a setting in another service, a version tag or a try on a real device? Then also give ${BY_HAND}: the steps, each with where it is done, so that somebody who has not read the issue can do them. The person is asked whether that is done, not whether to fix it, and issues that wait for this one go on with the merged change. Leave it out where any of it is work for a fixer.`

/** `short`: for a task with no room left. */
export const noteRules = (confidential = false, short = false) =>
  [
    `- When you have pushed a change, make your last message a note${short ? "" : " for whoever merges it,"} in plain text like this, with nothing before it. ${confidential ? NOT_IN_COMMIT : IN_COMMIT}`,
    NOTE_MARK,
    `What: what changes for users${short ? "" : ", in plain words"}.`,
    "Checked: how you checked it.",
    "Cause: what you found and did.",
    `Different: ${short ? "where you left the report" : "what you did otherwise than the report"}, and why.`,
    `Could break: what may change for users${short ? "" : " of this code"}.`,
    "Not checked: what you could not.",
    `${PART_LEFT}: yes or no${short ? "" : ": is a part of this issue not done?"}`,
    `${STILL_OPEN}: only if a part is left: what${short ? "" : " is not done, then what has to happen for it"}.`,
    `${BY_HAND}: only if a person has to do all that is left: the steps.`,
    ...(short ? [] : [STILL_OPEN_RULE]),
  ].join("\n")

/** The note as a last message. Also a topic (`topics.ts`). */
export const NOTE_FORM = [
  NOTE_MARK,
  "What: what changes for users, in plain words.",
  "Checked: how.",
  "Cause: what you found and did.",
  "Different: where you left the report, and why.",
  "Could break: for users of this code.",
  "Not checked: what you could not.",
  `${PART_LEFT}: yes or no: is something this issue asks for not done? With no, the merge closes it.`,
  `${STILL_OPEN}: only with yes: what, in one short plain sentence, then what has to happen for it.`,
  `${BY_HAND}: only if a person has to do all that is left: the steps.`,
].join("\n")

/**
 * For a session that looks up what counts as left. `tool`: what it ends with,
 * which has the fields. It looks the form up where that is missing.
 */
export const briefNoteRules = (confidential = false, tool?: string) => {
  const commit = confidential ? NOT_IN_COMMIT : IN_COMMIT
  return tool
    ? `- When you have pushed a change, end with ${tool}: a note for whoever merges it. ${commit} Without that tool, see the topic ending.`
    : `- When you have pushed a change, make your last message a note for whoever merges it, as plain text, with nothing before it. ${commit}\n${NOTE_FORM}`
}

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
  const steps = readByHand(note)
  const first = open
    ? `${PART_LEFT}: yes\n${STILL_OPEN}: ${open}\n${steps ? `${BY_HAND}: ${steps}\n` : ""}`
    : leftAnswer(note)
      ? `${PART_LEFT}: no\n`
      : ""
  const whole = `${first}${note}`
  return `${upTo(whole, NOTE_MAX - CUT.length).trimEnd()}${CUT}`
}

/** The yes or no of a note; null in one that was written without. */
function leftAnswer(note: string): { left: boolean; words: string } | null {
  for (const line of note.split("\n")) {
    const [, answer, words] = LEFT_LINE.exec(line) ?? []
    if (answer) return { left: answer.toLowerCase() === "yes", words: words! }
  }
  return null
}

/** What a note says is still open of its issue, on one line; null: nothing. */
export function readStillOpen(note: string | null): string | null {
  const answer = leftAnswer(note ?? "")
  if (answer && !answer.left) return null
  const text = openWords(note ?? "")
  if (answer) {
    return (
      [text, oneLine(answer.words, STILL_OPEN_MAX)].find(
        (words) => !NOTHING.test(words),
      ) ?? TRY_AGAIN.unnamed
    )
  }
  return NOTHING.test(text) || NOTHING_OF_IT.test(text) ? null : text
}

/**
 * The steps that are left for a person, each on its line; null where nothing is
 * left, or some of it is for a fixer.
 */
export function readByHand(note: string | null): string | null {
  if (!leftAnswer(note ?? "")?.left) return null
  const lines = note!.split("\n")
  const at = lines.findIndex((line) => HAND_LINE.test(line))
  if (at === -1) return null
  const after = lines.slice(at + 1)
  const end = after.findIndex((line) => NOTE_LABEL.test(line))
  const steps = [
    HAND_LINE.exec(lines[at]!)![1]!,
    ...(end === -1 ? after : after.slice(0, end)),
  ]
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n")
  return NOTHING.test(steps) ? null : upTo(steps, BY_HAND_MAX)
}

function openWords(note: string): string {
  const lines = note.split("\n")
  const at = lines.findIndex((line) => OPEN_LINE.test(line))
  if (at === -1) return ""
  const said = [OPEN_LINE.exec(lines[at]!)![1]!.trim()]
  for (const line of lines.slice(at + 1)) {
    if (LABEL_LINE.test(line) || (!line.trim() && said.some(Boolean))) break
    said.push(line)
  }
  return oneLine(said.join(" "), STILL_OPEN_MAX)
}

/**
 * The first sentence of what is left, for the question about it. Null where a
 * card cannot show it.
 */
export function nameOfRest(open: string): string | null {
  const text = firstSentences(open.replace(/^[\s*-]+/, ""), 1)
  const name = text.charAt(0).toUpperCase() + text.slice(1)
  if (
    countSentences(name) !== 1 ||
    [...name].length > WORDS_MAX.question ||
    summaryProblem(name)
  ) {
    return null
  }
  return /[.!?]$/.test(name) ? name : `${name}.`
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
