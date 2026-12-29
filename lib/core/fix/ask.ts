import { z } from "zod"

import {
  ASK_MAX,
  askDraftSchema,
  askOptionSchema,
  askSchema,
  OPTIONS_MAX,
  type Ask,
  type AskAction,
  type AskDraft,
  type AskOption,
} from "@/lib/core/contracts/ask"

import { WORD_RULES, wordProblems } from "@/lib/core/cards/words"

import { oneLine } from "./claude-sessions"
import { cutShort } from "./cut"
import { scrub } from "./scrub"

/**
 * What a session that needs a person asks, apart from its technical note: a
 * form (`lib/core/contracts/ask.ts`) at the end of its last message. It stays
 * in the stored note and is taken apart when it is read. The session has read
 * public text: these are words on a screen, and an option counts only once a
 * person presses it.
 */

export const ASK_MARK = "KAIDO-ASK:"

/** What a session on an issue may offer. The rest of the list is not its. */
export const ISSUE_ASKS: AskAction[] = [
  "comment",
  "close_fixed",
  "close_wont_fix",
  "close_not_a_bug",
  "hold",
]
/** And one on a pull request. */
export const PULL_ASKS: AskAction[] = ["merge", "fix", "close_pull_request"]

const FORM = `${ASK_MARK} {"summary": "<what is wrong or wanted, and what is needed to decide>", "question": "<one short question?>", "recommended": {"action": "...", "answer": "<the button>"}, "options": [<0 to ${OPTIONS_MAX} more, like recommended>]}`

const HOW_TO_SAY = WORD_RULES.map((rule) => `  ${rule}`)

export const ASK_RULES = [
  "  Here, first finish and push all that does not need it. End the message with this form as JSON. The person sees only that, on a phone, and does not remember the issue.",
  `  ${FORM}`,
  ...HOW_TO_SAY,
  '  Each choice is a button. action: comment (sends answer, like "Yes, build it" or "It is done", to this session), close_fixed, close_wont_fix, close_not_a_bug or hold. Only options may be left out, and answer where it is no comment.',
]

export const PULL_ASK_RULES = [
  "Then end that message with this form as JSON, for somebody who sees only that, on a phone:",
  FORM,
  ...HOW_TO_SAY,
  "Each choice is a button. action: fix (another session tries again), merge or close_pull_request. Leave out answer. Options may be left out too.",
]

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** One line of plain text each, without secrets. Null is left out. */
function cleaned(value: unknown): unknown {
  if (typeof value === "string") return oneLine(scrub(value), 4000)
  if (Array.isArray(value)) return value.map(cleaned)
  if (!isObject(value)) return value
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, entry]) => entry !== null)
      .map(([key, entry]) => [key, cleaned(entry)]),
  )
}

export type ReadForm = {
  /** Null: something is missing or wrong, and `problems` says what. */
  ask: Ask | null
  /** The fields that are right. */
  draft: AskDraft
  /** The fields that are not, one line each. */
  problems: string[]
}

/** The one check of a filled in form, whoever filled it in and however. */
export function readForm(given: unknown, allowed: AskAction[]): ReadForm {
  const form = cleaned(given)
  if (!isObject(form)) {
    return { ask: null, draft: {}, problems: ["it is not a JSON object"] }
  }
  const may = (option: unknown) =>
    isObject(option) && allowed.includes(option.action as AskAction)
  const problems: string[] = []
  const refused = isObject(form.recommended) && !may(form.recommended)
  if (refused) {
    problems.push(`recommended.action: must be one of ${allowed.join(", ")}`)
    delete form.recommended
  }
  if (Array.isArray(form.options)) {
    // What nobody may press is no button. The rest of the form still stands.
    const seen = new Set([JSON.stringify(keyOf(form.recommended))])
    form.options = form.options
      .filter((option) => {
        const key = JSON.stringify(keyOf(option))
        if (!may(option) || seen.has(key)) return false
        seen.add(key)
        return askOptionSchema.safeParse(option).success
      })
      .slice(0, OPTIONS_MAX)
  }
  const read = askSchema.safeParse(form)
  if (read.success) return { ask: read.data, draft: read.data, problems }
  for (const issue of read.error.issues) {
    const field = issue.path.join(".")
    if (field === "recommended" && refused) continue
    problems.push(
      `${field}: ${form[field] === undefined && issue.path.length === 1 ? "is missing" : issue.message}`,
    )
  }
  const shape = askDraftSchema.shape
  const draft = Object.fromEntries(
    Object.entries(shape).flatMap(([key, schema]) => {
      const field = schema.safeParse(form[key])
      return field.success && field.data !== undefined
        ? [[key, field.data]]
        : []
    }),
  )
  return { ask: null, draft, problems }
}

/**
 * The same check for who can still put it right: an option that `readForm`
 * leaves out is a problem here, and so are words that do not fit a card.
 */
export function checkForm(
  given: unknown,
  allowed: AskAction[],
): { ask: Ask | null; problems: string[] } {
  const { ask, problems: found } = readForm(given, allowed)
  const problems = [...found]
  const form = cleaned(given)
  const options =
    isObject(form) && Array.isArray(form.options) ? form.options : []
  if (options.length > OPTIONS_MAX) {
    problems.push(`options: at most ${OPTIONS_MAX}`)
  }
  for (const [index, option] of options.entries()) {
    const at = `options.${index}`
    if (!isObject(option)) {
      problems.push(`${at}: is not an object`)
    } else if (!allowed.includes(option.action as AskAction)) {
      problems.push(`${at}.action: must be one of ${allowed.join(", ")}`)
    } else {
      const issues = askOptionSchema.safeParse(option).error?.issues ?? []
      for (const { path, message } of issues) {
        problems.push(`${[at, ...path].join(".")}: ${message}`)
      }
    }
  }
  if (ask && problems.length === 0) problems.push(...wordProblems(ask))
  return { ask: problems.length === 0 ? ask : null, problems }
}

const keyOf = (option: unknown) =>
  isObject(option) ? [option.action, option.answer] : null

/** A card that Kaido made, with each text cut to what the schema allows. */
export function cutAsk(ask: Ask): Ask {
  const option = (one: AskOption): AskOption => ({
    ...one,
    ...(one.answer ? { answer: cutShort(one.answer, ASK_MAX.answer) } : {}),
    ...(one.then ? { then: cutShort(one.then, ASK_MAX.then) } : {}),
  })
  return {
    summary: cutShort(ask.summary, ASK_MAX.text),
    question: cutShort(ask.question, ASK_MAX.text),
    ...(ask.why ? { why: cutShort(ask.why, ASK_MAX.text) } : {}),
    ...(ask.done ? { done: cutShort(ask.done, ASK_MAX.text) } : {}),
    recommended: option(ask.recommended),
    options: ask.options.map(option),
  }
}

/** A stored form, or null when there is none or it is unreadable. */
export function readStored(value: unknown): Ask | null {
  const read = askSchema.safeParse(value)
  return read.success ? read.data : null
}

/** The form as a model's tool takes it, with only the actions it may offer. */
export function askJsonSchema(allowed: AskAction[]) {
  const option = askOptionSchema.safeExtend({ action: z.enum(allowed) })
  const { $schema: _, ...schema } = z.toJSONSchema(
    askSchema.extend({
      recommended: option.describe("The choice you would make."),
      options: z
        .array(option)
        .describe(`Up to ${OPTIONS_MAX} other choices the person may want.`),
    }),
    { io: "output" },
  )
  return withoutLimits(schema) as Record<string, unknown>
}

/** Strict tools refuse a schema that counts: `readForm` does that. */
function withoutLimits(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutLimits)
  if (!isObject(value)) return value
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !["minLength", "maxLength", "maxItems"].includes(key))
      .map(([key, entry]) => [key, withoutLimits(entry)]),
  )
}

/** Where the JSON object that starts at `from` ends, or -1. */
function endOf(text: string, from: number): number {
  let depth = 0
  let quoted = false
  for (let at = from; at < text.length; at++) {
    const char = text[at]
    if (quoted) {
      if (char === "\\") at++
      else if (char === '"') quoted = false
    } else if (char === '"') quoted = true
    else if (char === "{") depth++
    else if (char === "}" && --depth === 0) return at + 1
  }
  return -1
}

/** A message with its form apart, or null where it has none as JSON. */
export function splitForm(text: string): { form: string; rest: string } | null {
  const start = Math.max(
    text.lastIndexOf(`\n${ASK_MARK}`) + 1,
    text.startsWith(ASK_MARK) ? 0 : -1,
  )
  if (!text.startsWith(ASK_MARK, start)) return null
  const open = /^\s*(?:```(?:json)?\s*)?(?=\{)/.exec(
    text.slice(start + ASK_MARK.length),
  )
  if (!open) return null
  const from = start + ASK_MARK.length + open[0].length
  const end = endOf(text, from)
  if (end === -1) return null
  const before = text.slice(0, start).replace(/```(?:json)?\s*$/, "")
  const after = text.slice(end).replace(/^\s*```/, "")
  return {
    form: text.slice(from, end),
    rest: [before.trim(), after.trim()].filter(Boolean).join("\n"),
  }
}

export type Said = ReadForm & {
  /** What is not the form. */
  note: string | null
}

/** A note with its form apart. Without one, the note as it is. */
export function readAsk(note: string | null, allowed = ISSUE_ASKS): Said {
  const none = {
    ask: null,
    draft: {},
    problems: [`the form after ${ASK_MARK} is missing`],
    note,
  }
  if (!note) return none
  const split = splitForm(note)
  if (!split) return readLines(note) ?? none
  try {
    const read = readForm(JSON.parse(split.form), allowed)
    return { ...read, note: split.rest || null }
  } catch {
    return {
      ...none,
      problems: [`what follows ${ASK_MARK} is not valid JSON`],
    }
  }
}

/** A stored note for another session to read: its form in words. */
export function inWords(note: string): string {
  const { draft, note: rest } = readAsk(note)
  const { summary, question, why, done, recommended, options = [] } = draft
  if (!question || !splitForm(note)) return note
  const choice = (option: AskOption) =>
    [option.answer ?? option.action, option.then].filter(Boolean).join(": ")
  return [
    rest,
    summary && `About: ${summary}`,
    done && `Done: ${done}`,
    `Question: ${question}`,
    why && `Why: ${why}`,
    recommended && `Recommended: ${choice(recommended)}`,
    ...options.map((option) => `Or: ${choice(option)}`),
  ]
    .filter(Boolean)
    .join("\n")
}

const PART = /^(Why|Done|Recommended|Option):\s*(.*)$/

/**
 * The question as lines, from before it was a form: sessions that were given
 * their task then still write it so. It has no summary, so it is never whole.
 */
function readLines(note: string): Said | null {
  const lines = note.split("\n")
  const at = lines.findLastIndex((line) => line.trim().startsWith(ASK_MARK))
  if (at === -1) return null
  const question = [lines[at]!.trim().slice(ASK_MARK.length).trim()]
  const form: Record<string, unknown> = {}
  const options: { action: "comment"; answer: string; then?: string }[] = []
  /** What is no part of the question stays in the note. */
  const rest = lines.slice(0, at)
  let asking = true
  for (const line of lines.slice(at + 1).map((line) => line.trim())) {
    const [, part, words = ""] = PART.exec(line.replace(/^[-*] /, "")) ?? []
    if (part) {
      asking = false
      if (part === "Why" || part === "Done") {
        if (words) form[part.toLowerCase()] = oneLine(words, 400)
        continue
      }
      const [answer = "", ...then] = words.split("|")
      if (!answer.trim()) continue
      const what = oneLine(then.join("|"), 300)
      const option = {
        action: "comment" as const,
        answer: oneLine(answer, 200),
        ...(what ? { then: what } : {}),
      }
      if (part === "Recommended" && !form.recommended) form.recommended = option
      else options.push(option)
    } else if (asking && !line.startsWith("KAIDO-")) question.push(line)
    else rest.push(line)
  }
  form.question = oneLine(question.filter(Boolean).join(" "), 400)
  if (!form.question) return null
  return {
    ...readForm({ ...form, options }, ISSUE_ASKS),
    note: rest.join("\n").trim() || null,
  }
}
