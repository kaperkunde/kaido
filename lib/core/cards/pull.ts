import type { AskOption } from "@/lib/core/contracts/ask"
import type { PullRow } from "@/lib/core/pulls/list"
import { isOver } from "@/lib/core/pulls/store"
import { paths } from "@/lib/core/urls"
import { BUTTON, CONFIRM, QUESTION, SUMMARY } from "@/lib/strings/cards"

import { actButton, permissionQuestion } from "./issue"
import type { Act, Badge, CardButton, CardView, Confirm, Copy } from "./types"
import {
  countWords,
  firstSentences,
  joined,
  questionProblem,
  summaryOr,
} from "./words"

/** The card of a pull request, from its row in the list. */

export type PullCardFacts = {
  pull: PullRow
  /** The app it belongs to, else the repository. */
  app: string
  copy: Copy | null
  /** Of its issue, where that is what asks. */
  issue: CardView | null
}

type Merge = Extract<Act, { do: "merge" }>

const badgeOf = ({ issue, openedBy }: PullRow): Badge | null =>
  issue?.severity
    ? { severity: issue.severity }
    : issue?.kind
      ? { kind: issue.kind }
      : openedBy === "bots"
        ? { kind: "update" }
        : null

const working = ({ fixer, fixRun }: PullRow) =>
  Boolean((fixer && !isOver(fixer.state)) || fixRun?.working)

/** Pressing Merge, or null where that does nothing now. */
function mergeOf(pull: PullRow): Merge | null {
  const { fixer, hold, toFix } = pull
  if (!pull.github || pull.merged || pull.closed) return null
  if (pull.draft || pull.dropped || pull.block || pull.batch) return null
  if (pull.fixRun?.merges) return null
  const act = (more: Partial<Merge> = {}): Merge => {
    // What they agree to is this reason, so the server gets it back.
    const told = hold ?? toFix
    return {
      do: "merge",
      pull: {
        repoId: pull.repoId,
        number: pull.number,
        head: pull.head,
        base: pull.base,
      },
      fix: false,
      fixFirst: false,
      acceptNoChecks: false,
      acceptMissing: [],
      ...(told ? { acceptHold: told } : {}),
      ...more,
    }
  }
  if (fixer?.merge && !isOver(fixer.state)) {
    // It is wanted already. Once more, where the fixer's change asks for it.
    return fixer.asks && !fixer.stuck ? act({ fix: true }) : null
  }
  if (working(pull)) return pull.onGithub ? null : act({ fix: true })
  if (pull.checks === "failed" || pull.conflicts) return null
  const bare = pull.checks === "none"
  const missing = fixer?.missing ?? []
  if (missing.length > 0) {
    return act({ acceptMissing: missing, acceptNoChecks: bare })
  }
  const early =
    pull.notStarted.length > 0 ||
    ["running", "held", "cancelled", "unknown"].includes(pull.checks) ||
    (pull.conflicts === null && !bare)
  return early ? act({ fix: true }) : act({ acceptNoChecks: bare })
}

/** What is said before a merge that something speaks against. */
function mergeConfirm(
  pull: PullRow,
  act: Merge,
  /** The question had it: not said again. */
  answered: boolean,
): Confirm | undefined {
  const against = [
    answered ? null : (act.acceptHold ?? null),
    !act.acceptHold && !answered && pull.opinion?.verdict === "close"
      ? pull.opinion.summary
      : null,
    act.acceptMissing.length > 0 ? CONFIRM.neverRan(act.acceptMissing) : null,
    act.acceptNoChecks ? CONFIRM.noChecks : null,
    pull.protectedChange,
  ].filter((one) => one !== null)
  return against.length > 0
    ? { text: against.join("\n\n"), yes: BUTTON.mergeAnyway }
    : undefined
}

/** Sending it to the fixer, or null where there is nothing to put right. */
function fixOf(pull: PullRow): Merge | null {
  if (!pull.github || pull.merged || pull.closed || pull.batch) return null
  if (!pull.ownBranch || !pull.fixing || pull.draft) return null
  const stuck = pull.fixer?.stuck === true
  if (working(pull) && !stuck) return null
  const red = pull.checks === "failed" || pull.conflicts === true
  if (!stuck && !red && !pull.toFix) return null
  return {
    do: "merge",
    pull: {
      repoId: pull.repoId,
      number: pull.number,
      head: pull.head,
      base: pull.base,
    },
    fix: true,
    fixFirst: !stuck && Boolean(pull.toFix),
    acceptNoChecks: false,
    acceptMissing: [],
    ...(pull.hold ? { acceptHold: pull.hold } : {}),
  }
}

type Asked = {
  summary: string
  question: string | null
  answers: CardButton[]
  covers: CardButton["kind"][]
}

const https = (url: string | null | undefined) =>
  url?.startsWith("https://") ? url : null

/** What only a person can do for the merge, on GitHub. */
function blocked(pull: PullRow, about: string): Asked | null {
  const { block } = pull
  if (!block) return null
  const out = (label: string, url: string | null | undefined) => {
    const page = https(url)
    return page
      ? [actButton("answer", label, { do: "open" as const, url: page })]
      : []
  }
  const permission = block.code === "permission"
  return {
    summary: joined([
      firstSentences(about, 1),
      block.why,
      block.said && SUMMARY.github(block.said),
    ]),
    question: permission ? QUESTION.workflows : QUESTION.onGithub,
    answers: permission
      ? [
          ...out(BUTTON.appSettings, block.steps[0]?.url),
          actButton("answer", BUTTON.checkAgain, {
            do: "recheck",
            repoId: pull.repoId,
          }),
        ]
      : [
          ...out(BUTTON.onGithub, block.pullUrl),
          // Trying again helps where it is about this merge.
          ...(block.code === "switched_off"
            ? []
            : [
                actButton("answer", BUTTON.checkAgain, {
                  do: "merge",
                  pull: {
                    repoId: pull.repoId,
                    number: pull.number,
                    head: pull.head,
                    base: pull.base,
                  },
                  fix: true,
                  fixFirst: false,
                  acceptNoChecks: false,
                  acceptMissing: [],
                }),
              ]),
        ],
    covers: [],
  }
}

function askedOf({ pull, issue }: PullCardFacts, about: string): Asked {
  const none: Asked = {
    summary: joined([
      firstSentences(about),
      pull.waitsFor && !pull.merged && !pull.closed ? pull.waitsFor : null,
      pull.closed ? (pull.fixer?.outcome ?? null) : null,
    ]),
    question: null,
    answers: [],
    covers: [],
  }
  if (pull.at.state !== "needs_you") return none
  const permission = pull.fixer?.permission
  if (permission) {
    return {
      ...permissionQuestion(
        {
          runId: pull.fixer!.runId,
          sessionUrl: pull.fixer!.sessionUrl,
          ...permission,
        },
        true,
      ),
      covers: [],
    }
  }
  // The fixer's own question is its issue's.
  if (pull.fixRun?.working && issue?.question) {
    return {
      summary: issue.summary,
      question: issue.question,
      answers: issue.answers,
      covers: [],
    }
  }
  const { ask } = pull
  if (!ask) return blocked(pull, about) ?? none

  const summary = joined([
    summaryOr(ask.summary, pull.issue?.summary ?? ""),
    ask.why && countWords(ask.why) <= 60 ? firstSentences(ask.why, 2) : null,
    pull.protectedChange,
    pull.inMain,
  ])
  const merge = mergeOf(pull)
  const fix = fixOf(pull)
  const written = questionProblem(ask.question) ? null : ask.question
  const { action } = ask.recommended
  const mergeAs = (label: string, answered: boolean): CardButton[] =>
    merge
      ? [actButton("answer", label, merge, mergeConfirm(pull, merge, answered))]
      : []
  const step = pull.hold && pull.opinion?.verdict !== "close"
  if (action === "hold" && step && merge) {
    return {
      summary,
      question: written ?? QUESTION.step,
      answers: [
        ...mergeAs(BUTTON.mergeAfterStep, true),
        actButton("answer", BUTTON.notYet, holdOf(pull)),
      ],
      covers: ["merge", "hold"],
    }
  }
  const options: Partial<Record<AskOption["action"], () => Asked | null>> = {
    merge: () => ({
      summary,
      question: QUESTION.merge(pull.base),
      answers: mergeAs(BUTTON.merge, false),
      covers: ["merge"],
    }),
    fix: () =>
      fix && {
        summary,
        question: pull.fixer?.stuck
          ? QUESTION.tryAgain
          : (written ?? QUESTION.sendBack),
        answers: [actButton("answer", BUTTON.fix, fix)],
        covers: ["fix"],
      },
    close_pull_request: () => ({
      summary,
      question: QUESTION.close_pull_request,
      answers: [
        actButton("answer", BUTTON.close, {
          do: "close_pull",
          pull: { repoId: pull.repoId, number: pull.number, head: pull.head },
          anyway: false,
        }),
      ],
      covers: ["close"],
    }),
  }
  const made = options[action]?.()
  if (made && made.answers.length > 0) return made
  return {
    summary: joined([summary, pull.waitsFor]),
    question: QUESTION.hold,
    answers: [actButton("answer", BUTTON.hold, holdOf(pull))],
    covers: ["hold"],
  }
}

const holdOf = ({ repoId, number }: PullRow): Act => ({
  do: "hold_pull",
  pull: { repoId, number },
})

function closeOf(pull: PullRow, issue: CardView | null): CardButton | null {
  // A fixer at work ends with its issue.
  if (pull.fixRun?.working) {
    return issue?.actions.find(({ kind }) => kind === "close") ?? null
  }
  if (!pull.github) return null
  const { opinion, hold } = pull
  const verdict = opinion?.verdict ?? (hold ? "step" : null)
  const against =
    verdict && verdict !== "close" ? (opinion?.summary ?? hold) : null
  return actButton(
    "close",
    BUTTON.close,
    {
      do: "close_pull",
      pull: { repoId: pull.repoId, number: pull.number, head: pull.head },
      anyway: against !== null,
    },
    {
      text: joined([against, CONFIRM.closePull]),
      yes: BUTTON.close,
    },
  )
}

export function pullCard(facts: PullCardFacts): CardView {
  const { pull, app, issue } = facts
  const { at, repoId, number, opinion } = pull
  const about =
    pull.ask?.summary ?? opinion?.summary ?? pull.issue?.summary ?? ""
  const asked = askedOf(facts, about)
  const covers = new Set(asked.covers)
  const button = (
    kind: CardButton["kind"],
    make: () => CardButton | null | undefined | false,
  ): CardButton[] => {
    const made = covers.has(kind) ? null : make()
    return made ? [made] : []
  }
  const over = pull.merged || pull.closed
  const merge = mergeOf(pull)
  const fix = fixOf(pull)
  // Where something else is asked, a merge goes against that.
  const anyway = asked.question !== null
  return {
    of: "pull",
    key: `pull-${repoId}-${number}`,
    name: `${app} PR ${number}`,
    href: paths.pull(repoId, number),
    badge: badgeOf(pull),
    title: pull.issue?.title ?? pull.title,
    state: pull.state,
    summary: asked.summary,
    question: asked.question,
    answers: asked.answers,
    actions: over
      ? []
      : [
          ...button(
            "merge",
            () =>
              merge &&
              at.state !== "on_hold" &&
              actButton(
                "merge",
                anyway ? BUTTON.mergeAnyway : BUTTON.merge,
                merge,
                mergeConfirm(pull, merge, false),
              ),
          ),
          ...button(
            "triage",
            () =>
              at.owner === "triage" &&
              opinion &&
              !opinion.byRule &&
              (opinion.state === "made" || opinion.state === "failed") &&
              actButton("triage", BUTTON.triage, {
                do: "opinion",
                pull: { repoId, number },
              }),
          ),
          ...button("fix", () => fix && actButton("fix", BUTTON.fix, fix)),
          ...button("close", () => closeOf(pull, issue)),
          ...button("hold", () =>
            at.state === "on_hold"
              ? actButton("resume", BUTTON.resume, {
                  do: "resume_pull",
                  pull: { repoId, number },
                })
              : actButton("hold", BUTTON.hold, holdOf(pull)),
          ),
        ],
    talk: {
      owner: at.owner,
      about: { pull: { repoId, number } },
      copy: facts.copy,
      sends: !over,
    },
  }
}
