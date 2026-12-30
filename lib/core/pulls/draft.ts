import { cutShort } from "@/lib/core/fix/cut"
import { scrub } from "@/lib/core/fix/scrub"
import { shortRepo } from "@/lib/core/issues/labels"
import { DRAFT } from "@/lib/strings/pulls"

import { plainWords } from "./opinion"
import type { StoredPull } from "./snapshot"

/**
 * Why a pull request is still a draft: what its own description says, and what
 * Kaido knows of the pull requests named there. Fixed rules, so that it works
 * without a model, and careful ones: what they do not recognize is shown in
 * the author's words or called unknown, never guessed.
 */

/** Something else that has to happen first. */
export type Need = {
  name: string
  /** Null: Kaido cannot tell. */
  open: boolean | null
  /** Of an open one that Kaido lists. */
  pull: {
    repoId: string
    number: number
    checks: StoredPull["checks"]
    draft: boolean
  } | null
}

export type DraftWhy = {
  /**
   * dependency: something else comes first. author: its author has work to do.
   * unknown: neither is clear.
   */
  by: "dependency" | "author" | "unknown"
  needs: Need[]
  /** What is not over yet of them, by name. */
  what: string | null
  /** All of it for a card. The description's words in it are untrusted. */
  says: string
  /** The step after that, where the description has one. Untrusted. */
  next: string | null
  /** Untrusted. Null: not read yet. */
  description: string | null
}

const DESCRIPTION_MAX = 6000
/** More than is kept: what is taken out makes it shorter. */
const READ_MAX = 8000
const SAID_MAX = 260
const NEEDS_MAX = 5

/**
 * The start of it, up to the end of a word: half a secret is not known as one.
 * Only a very long word is cut.
 */
function startOf(text: string): string {
  if (text.length <= READ_MAX) return text
  const start = text.slice(0, READ_MAX)
  const end = Math.max(start.lastIndexOf(" "), start.lastIndexOf("\n"))
  return end > DESCRIPTION_MAX ? start.slice(0, end) : start
}

/** What is kept of a description: plain text, without secrets or comments. */
export function storedDescription(body: string): string {
  const text = body
    .slice(0, 60_000)
    .replace(/<!--[\s\S]*?(?:-->|$)/g, "")
    // Release notes and logs, folded away.
    .replace(/<details\b[\s\S]*?(?:<\/details>|$)/gi, "")
    // A package at a version is no address.
    .replace(/([\w-])@(?=\d+\.\d+\.\d)/g, "$1 ")
  const lines = scrub(startOf(text))
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]+/gu, (hidden) =>
          hidden.includes("\t") ? " " : "",
        )
        .trimEnd(),
    )
  return cutShort(
    lines
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim(),
    DESCRIPTION_MAX,
  )
}

const FORGE_URL =
  /https?:\/\/[^\s/()]+\/([\w.-]+\/[\w.-]+)\/(pull|pulls|issues)\/(\d+)[^\s)\]>]*/gi

/** Links to a pull request or an issue, as people write them. */
const withRefs = (text: string) =>
  text
    .replace(/\[[^\]\n]*\]\((https?:[^\s)]+)\)/g, (whole, url: string) =>
      url.search(FORGE_URL) === 0 ? url : whole,
    )
    .replace(
      FORGE_URL,
      (_, repo: string, kind: string, number: string) =>
        `${/^pull/i.test(kind) ? "PR " : ""}${repo}#${number}`,
    )

type Line = {
  text: string
  /** Of the heading it stands under. */
  under: "needs" | "todo" | "next" | null
  /** A box that nobody ticked. */
  task: boolean
}

const UNDER: [Exclude<Line["under"], null>, RegExp][] = [
  ["needs", /^(?:depends on|dependencies|blocked by|blockers?|waits? for)\b/i],
  ["next", /^(?:next|next steps?|afterwards|follow[- ]?ups?)\W*$/i],
  [
    "todo",
    /^(?:to-?\s?dos?|remaining(?: work)?|still to do|left to do|open tasks)\W*$/i,
  ],
]

const underOf = (text: string) =>
  UNDER.find(([, heading]) => heading.test(text))?.[0] ?? null

const SENTENCES = new Intl.Segmenter("en", { granularity: "sentence" })

/** The sentences, each with what stands above it. */
function linesOf(description: string): Line[] {
  const paragraphs: Line[] = []
  let under: Line["under"] = null
  let goesOn = false
  let code = false
  for (const raw of withRefs(description).split("\n")) {
    const line = raw.trim()
    if (/^(?:```|~~~)/.test(line)) code = !code
    if (code || !line || /^(?:```|~~~|>|\|)/.test(line)) {
      goesOn = false
      continue
    }
    const heading =
      /^#{1,6}\s+(.*)$/.exec(line)?.[1] ??
      /^\*\*([^*]+)\*\*:?$/.exec(line)?.[1] ??
      /^([^:]{1,30}):$/.exec(line)?.[1]
    if (heading) {
      under = underOf(heading.trim())
      goesOn = false
      continue
    }
    const item = /^(?:[-*+]|\d+[.)])\s+(?:\[([ xX])\]\s+)?(.*)$/.exec(line)
    // Done.
    if (item?.[1]?.toLowerCase() === "x") {
      goesOn = false
      continue
    }
    const text = (item?.[2] ?? line).replace(/\*\*|__|`/g, "")
    if (goesOn && !item) paragraphs.at(-1)!.text += ` ${text}`
    else paragraphs.push({ text, under, task: item?.[1] === " " })
    goesOn = true
  }
  return paragraphs.flatMap((row) =>
    [...SENTENCES.segment(row.text)].map(({ segment }) => ({
      ...row,
      text: segment.trim(),
    })),
  )
}

const WAITS =
  /\b(?:block(?:ed|er) (?:by|on)|depend(?:s|ing|ent)? (?:up)?on|wait(?:s|ing)? (?:for|on)|pending|on hold|requires?|needs?|builds? on|stacked on)\b|\b(?:until|once)\b|\bmerged? after\b|^after\b/i
/** It is about this pull request, also where it names nothing to look up. */
const ABOUT_THIS =
  /^(?:still )?(?:blocked|waiting|waits|pending|on hold)\b|\bdraft\b.*\b(?:because|until|while|pending|as|since|for)\b|\b(?:do not|don['’]t) merge\b/i
/** "No longer blocked by", "does not depend on", "was waiting for". */
const NOT_NOW =
  /\b(?:no longer|not|n['’]t|never|isn['’]t|doesn['’]t|was|were|previously|formerly)\s+(?:\w+\s+)?(?:block|depend|wait|pending|need|require|on hold)|\b(?:until|once|after)\b.*\b(?:was|were)\b/i

/** Of the pull request or its author, not of what the code does. */
const AUTHOR = new RegExp(
  [
    /^(?:to-?do|wip)\b/,
    /\bwork in progress\b/,
    /\bleft to do\b/,
    /^still (?:needs?|missing|to do)\b/,
    /^not (?:yet )?(?:ready|finished|done|complete)\b/,
    /\b(?:this|it|PR|pull request) is not (?:yet )?(?:ready|finished|done|complete)\b/,
    /\b(?:this|it|PR|pull request|I|we) still (?:needs?|has to|have to|want to)\b/,
    /\bauthor (?:still )?(?:needs? to|has to|must|will)\b/,
    /\bI(?:['’]ll| will| need to| have to| want to)\b/,
  ]
    .map(({ source }) => source)
    .join("|"),
  "i",
)
const NOTHING =
  /\b(?:no|nothing|without)\b.*\b(?:action|needed|required|left|to do|feedback)\b/i
/** Others tick these. */
const OTHERS = /\b(?:review\w*|approv\w*|CI|checks?)\b/i
const NEXT = /^(?:then|next|after (?:that|this|which)|afterwards)\b/i

/** "PR owner/name#1", "name #1", "pull request #1" or "#1". */
const REF =
  /(?:\b(PR|pull request)\s+)?(?:\b([\w.-]+\/[\w.-]+)|\b([\w.-]+)\s?)?#(\d{1,9})\b/gi
/** Without one of these, a package at a version is only one that it uses. */
const NOT_OUT =
  /\b(?:block\w*|wait\w*|pending|on hold|until|once|publish\w*|releas\w*)\b/i
const PACKAGE =
  /(@[\w.-]+\/[\w.-]+)\s+(?:version\s+)?v?(\d+\.\d+\.\d+(?:-\w+(?:\.\w+)*)?)/gi

/** One repository of the organization, as Kaido last read it. */
export type KnownRepo = {
  id: string
  fullName: string
  open: StoredPull[]
  /** All its open ones are in there. */
  whole: boolean
}

function needsIn(
  text: string,
  { number, repo, repos }: { number: number; repo: string; repos: KnownRepo[] },
): Need[] {
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
  const refs = [...text.matchAll(REF)].flatMap((found): Need[] => {
    const [, said, full, word = ""] = found
    const digits = Number(found[4])
    // "library #12", as people write it of a repository next door.
    const near = repos.filter(({ fullName }) => same(shortRepo(fullName), word))
    const name = full ?? (near.length === 1 ? near[0]!.fullName : repo)
    const own = same(name, repo)
    if (own && digits === number) return []
    const known = repos.find(({ fullName }) => same(fullName, name))
    const pull = known?.open.find((one) => one.number === digits)
    // Without that word it can be an issue, which Kaido does not look up.
    const isPull = Boolean(said) || /^(?:PR|request)$/i.test(word)
    return [
      {
        name: own ? `#${digits}` : `${shortRepo(name)} #${digits}`,
        open: pull ? true : known?.whole && isPull ? false : null,
        pull: pull
          ? {
              repoId: known!.id,
              number: digits,
              checks: pull.checks,
              draft: pull.draft,
            }
          : null,
      },
    ]
  })
  const packages = [...(NOT_OUT.test(text) ? text.matchAll(PACKAGE) : [])].map(
    ([, name, version]): Need => ({
      name: `${name} ${version}`,
      open: null,
      pull: null,
    }),
  )
  return [...refs, ...packages]
}

const words = (text: string) => plainWords(text, SAID_MAX)
/** The label in front of it says that it comes next. */
const step = (text: string) =>
  words(text.replace(/^(?:then|next(?: steps?)?)\b[\s,:]*/i, "")).replace(
    /^\p{Ll}/u,
    (first) => first.toUpperCase(),
  )

export function draftWhy(
  pull: Pick<
    StoredPull,
    "number" | "base" | "description" | "review" | "ownBranch"
  >,
  around: { repo: string; repos: KnownRepo[] },
): DraftWhy {
  const { description } = pull
  const at = { number: pull.number, ...around }
  const needs = new Map<string, Need>()
  /** What it waits for, in the description's words; `loose` names nothing. */
  let why: string | null = null
  let loose: string | null = null
  let todo: string | null = null
  let next: string | null = null
  for (const { text, under, task } of linesOf(description ?? "")) {
    if (NOT_NOW.test(text)) continue
    const waits = under === "needs" || WAITS.test(text)
    const found = waits ? needsIn(text, at) : []
    if (found.length > 0) {
      why ??= words(text)
      for (const need of found) {
        if (needs.size < NEEDS_MAX && !needs.has(need.name)) {
          needs.set(need.name, need)
        }
      }
    } else if (under === "next" || NEXT.test(text)) next ??= step(text)
    else if (ABOUT_THIS.test(text)) loose ??= words(text)
    else if (
      under === "todo" ||
      (task && !OTHERS.test(text)) ||
      (AUTHOR.test(text) && !NOTHING.test(text))
    ) {
      todo ??= words(text)
    }
  }

  const all = [...needs.values()]
  const left = all.filter(({ open }) => open !== false)
  const base = {
    needs: all,
    what: null,
    next: next ?? (why ? todo : null),
    description,
  }
  const says = (...parts: (string | null)[]) =>
    parts.filter((part) => part !== null).join(" ")
  const quoted = (text: string | null) => text && DRAFT.says(text)
  const then = base.next && DRAFT.next(base.next)

  if (pull.review === "changes") {
    return {
      ...base,
      by: "author",
      says: says(DRAFT.review, quoted(why ?? loose ?? todo), then),
    }
  }
  if (left.length > 0) {
    const names = DRAFT.names(left.map(({ name }) => name))
    return {
      ...base,
      by: "dependency",
      what: names,
      says: says(
        DRAFT.waits(
          names,
          left.every(({ open }) => open),
        ),
        quoted(why),
        then,
      ),
    }
  }
  if (all.length > 0) {
    // What else the sentence waits for, such as a release, is not known.
    return {
      ...base,
      by: "unknown",
      says: says(
        DRAFT.over(DRAFT.names(all.map(({ name }) => name))),
        quoted(why),
        then,
      ),
    }
  }
  if (todo) {
    return {
      ...base,
      by: "author",
      says: says(DRAFT.author, quoted(todo), then),
    }
  }
  if (loose) {
    return { ...base, by: "unknown", says: says(DRAFT.is, quoted(loose), then) }
  }
  // It goes into the branch of another one that is open.
  const own = around.repos.find(({ fullName }) => fullName === around.repo)
  const below = own?.open.find(
    (one) =>
      one.ownBranch && one.head === pull.base && one.number !== pull.number,
  )
  if (own && below) {
    const { number, checks, draft } = below
    const name = `#${number}`
    return {
      ...base,
      by: "dependency",
      needs: [
        { name, open: true, pull: { repoId: own.id, number, checks, draft } },
      ],
      what: name,
      says: says(DRAFT.stacked(name), then),
    }
  }
  return {
    ...base,
    by: "unknown",
    says: says(description === null ? DRAFT.unread : DRAFT.silent, then),
  }
}
