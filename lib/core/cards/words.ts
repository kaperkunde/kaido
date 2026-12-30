import {
  ASK_MAX,
  type Ask,
  type AskDraft,
  type AskOption,
} from "@/lib/core/contracts/ask"
import { cutShort } from "@/lib/core/fix/cut"

/**
 * What a card says, checked: a person decides on a phone, without having read
 * the issue. The words may be a model's, so what does not fit goes back to it
 * once, and Kaido's own words take its place after that.
 */

export const WORDS_MAX = { sentences: 3, question: 140, answer: 4 }
const SUMMARY_MAX = 600

const SENTENCES = new Intl.Segmenter("en", { granularity: "sentence" })
const sentencesOf = (text: string): string[] =>
  [...SENTENCES.segment(text)].map(({ segment }) => segment)

export const countSentences = (text: string): number =>
  sentencesOf(text.trim()).filter((part) => part.trim()).length

/** `src/a.ts`, `lib/core/fix`, `config.yaml`: names nobody on a phone needs. */
const FILE =
  /(?:^|[\s(“"'`])(?:[\w@-]+\.(?:tsx?|jsx|mjs|cjs|css|scss|json|ya?ml|toml|sql|py|prisma|lock)\b|(?:[\w.@-]+\/)+[\w@-]+\.\w+|(?:[\w.@-]+\/){2,}[\w.@-]+)/
/** A card is nobody's: only a chat has somebody who says "I". */
const SELF = /(?:^|[\s(“"])I(?:['’](?:m|ve|ll|d))?(?=[\s,.;:!?)”"]|$)/

export const countWords = (text: string) =>
  text.trim().split(/\s+/).filter(Boolean).length

export function questionProblem(question: string): string | null {
  const text = question.trim()
  if (!text.endsWith("?")) return "must end in a question mark"
  if (countSentences(text) > 1) return "must be one sentence"
  if ([...text].length > WORDS_MAX.question) {
    return `must be at most ${WORDS_MAX.question} characters`
  }
  if (SELF.test(text)) return 'must not say "I"'
  if (FILE.test(text)) return "must not name a file"
  return null
}

export function summaryProblem(summary: string): string | null {
  if (countSentences(summary) > WORDS_MAX.sentences) {
    return `must be at most ${WORDS_MAX.sentences} sentences`
  }
  if (SELF.test(summary)) return 'must not say "I"'
  if (FILE.test(summary)) return "must not name a file"
  return null
}

export function answerProblem(answer: string): string | null {
  if (countWords(answer) > WORDS_MAX.answer) {
    return `must be at most ${WORDS_MAX.answer} words`
  }
  if (SELF.test(answer)) return 'must not say "I"'
  return null
}

/** The words of a summary, or what else there is where they do not fit. */
export function summaryOr(text: string, other: string): string {
  const words = firstSentences(text)
  return words && !summaryProblem(words) ? words : firstSentences(other)
}

/** The whole answer is asked about first where the button cannot hold it. */
export function shortLabel(answer: string): string {
  return countWords(answer) <= WORDS_MAX.answer
    ? answer
    : `${answer.trim().split(/\s+/).slice(0, WORDS_MAX.answer).join(" ")}…`
}

/**
 * What of a form can be shown, after it was sent back once: words that do not
 * fit are left out, and Kaido's own take their place.
 */
export function fittingWords(draft: AskDraft): AskDraft {
  const { summary, question, recommended, options, ...rest } = draft
  const fits = (option: AskOption) =>
    !option.answer || answerProblem(option.answer) === null
  const cut = summary && summaryOr(summary, "")
  return {
    ...rest,
    ...(cut ? { summary: cut } : {}),
    ...(question && !questionProblem(question) ? { question } : {}),
    ...(recommended && fits(recommended) ? { recommended } : {}),
    ...(options ? { options: options.filter(fits) } : {}),
  }
}

/** For a task or a prompt: how the words of a form have to be. */
export const WORD_RULES = [
  `summary: 1 to ${WORDS_MAX.sentences} sentences, at most ${ASK_MAX.text} characters: what is wrong or wanted, and what the person needs to know to decide. Plain words, no names of files.`,
  `question: one short sentence of at most ${WORDS_MAX.question} characters that ends in "?". It asks exactly for what the recommended button does, as in "Move this issue to the website and fix it there?" with the button "Move to website".`,
  `answer: the button itself, at most ${WORDS_MAX.answer} words, without an explanation. Nothing explains a button, so what it means has to be clear from the summary and the question.`,
  'Never say "I" or "we": no person speaks on the card.',
]

/** What is wrong with the words of a form, one line each. */
export function wordProblems(ask: Ask): string[] {
  const problems: string[] = []
  const add = (field: string, problem: string | null) => {
    if (problem) problems.push(`${field}: ${problem}`)
  }
  add("summary", summaryProblem(ask.summary))
  add("question", questionProblem(ask.question))
  if (ask.recommended.answer) {
    add("recommended.answer", answerProblem(ask.recommended.answer))
  }
  for (const [index, { answer }] of ask.options.entries()) {
    if (answer) add(`options.${index}.answer`, answerProblem(answer))
  }
  return problems
}

const flat = (text: string) => text.replace(/\s+/g, " ").trim()

/** The first sentences of a text, whole, and not too long for a card. */
export function firstSentences(
  text: string,
  max = WORDS_MAX.sentences,
): string {
  const parts = sentencesOf(flat(text)).slice(0, max)
  return cutShort(parts.join("").trim(), SUMMARY_MAX)
}

/**
 * What it is about, then what has to be known to decide: together no more than
 * a card has room for. The first sentence of each part goes first.
 */
export function threeOf(about: string, know: string): string {
  const max = WORDS_MAX.sentences
  const more = firstSentences(know, about ? max - 1 : max)
  const left = max - countSentences(more)
  return joined([left > 0 ? firstSentences(about, left) : null, more])
}

const ended = (text: string) => (/[.!?…:)”"]$/.test(text) ? text : `${text}.`)

/** One after another, without what an earlier one says already. */
export function joined(parts: (string | null | undefined)[]): string {
  const said: string[] = []
  for (const part of parts) {
    const text = part ? flat(part) : ""
    if (text && !said.some((one) => one.includes(text))) said.push(ended(text))
  }
  return said.join(" ")
}
