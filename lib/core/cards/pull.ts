import type { AskOption } from "@/lib/core/contracts/ask"
import type { PullRow } from "@/lib/core/pulls/list"
import { isOver } from "@/lib/core/pulls/store"
import { paths } from "@/lib/core/urls"
import {
  BUTTON,
  CARD_UNTIL,
  CONFIRM,
  QUESTION,
  SUMMARY,
} from "@/lib/strings/cards"
import { PULL_ASK, PULL_RUN, PULLS } from "@/lib/strings/pulls"

import { actButton, elsewhere, permissionQuestion, type Asked } from "./issue"
import type { Act, Badge, CardButton, CardView, Confirm, Copy } from "./types"
import {
  countSentences,
  firstSentences,
  joined,
  questionProblem,
  summaryOr,
  threeOf,
  WORDS_MAX,
} from "./words"

/** The card of a pull request, from its row in the list. */

export type PullCardFacts = {
  pull: PullRow
  /** The app it belongs to, else the repository. */
  app: string
  copy: Copy | null
  /** Of its open issue, whose fixer or whose Fix it is. */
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
    // It is wanted already. Once more, where the fixer's change asks for it, or
    // without waiting until the update is older.
    if (fixer.asks && !fixer.stuck) return act({ fix: true })
    return pull.at.reason === "update_age" &&
      fixer.missing.length > 0 &&
      !pull.conflicts
      ? act({ fix: true, acceptMissing: fixer.missing })
      : null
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
    act.acceptMissing.length === 0
      ? null
      : pull.at.reason === "update_age"
        ? CONFIRM.tooYoung
        : CONFIRM.neverRan(act.acceptMissing),
    act.acceptNoChecks ? CONFIRM.noChecks : null,
    pull.protectedChange,
  ].filter((one) => one !== null)
  return against.length > 0
    ? { text: against.join("\n\n"), yes: BUTTON.mergeAnyway }
    : undefined
}

/** Sending it to the fixer to put right what is wrong and merge it, or null. */
function fixOf(pull: PullRow): Merge | null {
  if (!pull.github || pull.merged || pull.closed || pull.batch) return null
  if (!pull.ownBranch || !pull.fixing || pull.draft) return null
  const stuck = pull.fixer?.stuck === true
  if (pull.at.state === "fixing" || (working(pull) && !stuck)) return null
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

/** With nothing red: back to the fixer, with what was said about it. */
function sendBack(pull: PullRow): Act | null {
  const over = pull.merged || pull.closed || pull.draft || pull.dropped
  if (over || !pull.github || !pull.ownBranch || !pull.fixing) return null
  if (working(pull) || pull.batch) return null
  if (pull.at.state === "fixing" || pull.at.state === "on_hold") return null
  return {
    do: "fix_pull",
    pull: { repoId: pull.repoId, number: pull.number },
  }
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

/** All of why it is a draft, and what it changes where that leaves room. */
function drafted(about: string, why: string): string {
  const said = firstSentences(why)
  const left = WORDS_MAX.sentences - countSentences(said)
  return joined([left > 0 ? firstSentences(about, left) : null, said])
}

/** Where nothing is asked: what it changes, and what comes next. */
function told(
  { at, change, waitsFor, wrong, ...pull }: PullRow,
  about: string,
) {
  if (at.state === "on_hold" && pull.heldFor) {
    return threeOf(about, pull.heldFor)
  }
  if (pull.closed) return threeOf(change ?? "", pull.fixer?.outcome ?? "")
  // Why it waits says more here than what it changes.
  if (at.state === "waiting" && pull.draftWhy && waitsFor) {
    return drafted(about, waitsFor)
  }
  if (at.state === "waiting") return threeOf(about, waitsFor ?? "")
  const itself =
    at.state === "fixing" &&
    (pull.batch || pull.fixRun?.merges || pull.fixer?.merge) &&
    at.reason !== "merging"
  // Where nobody said what it changes, what the fixer has to put right.
  const what = about || (at.state === "fixing" && wrong) || ""
  return threeOf(what, itself ? PULL_ASK.itself : "")
}

function askedOf({ pull, issue }: PullCardFacts, about: string): Asked {
  const none: Asked = {
    summary: told(pull, about),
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
      quote: issue.quote,
      question: issue.question,
      answers: issue.answers,
      covers: [],
    }
  }
  const { ask } = pull
  if (!ask) {
    const { reason } = pull.at
    return (
      blocked(pull, about) ??
      elsewhere({
        reason,
        about,
        sessionUrl: pull.fixer?.sessionUrl ?? pull.fixRun?.sessionUrl ?? null,
        prUrl: pull.url,
        github: pull.github,
        hold: holdOf(pull),
      })
    )
  }

  // The title is on the card already.
  const changes = ask.summary === pull.title ? "" : ask.summary
  const summary = threeOf(
    summaryOr(changes, about),
    joined([
      pull.protectedChange &&
        (pull.protectedChange.includes(PULL_RUN.beyondConflicts)
          ? PULLS.beyondShort
          : PULLS.protectedShort),
      pull.inMain,
      ask.why,
    ]),
  )
  const merge = mergeOf(pull)
  const fix = fixOf(pull)
  const written = questionProblem(ask.question) ? null : ask.question
  const { action } = ask.recommended
  // Closing its update is how the bot is told.
  const ignores = ask.question === PULL_ASK.question.ignore
  const mergeAs = (label: string, answered: boolean): CardButton[] =>
    merge
      ? [actButton("answer", label, merge, mergeConfirm(pull, merge, answered))]
      : []
  if (action === "hold" && pull.step && merge) {
    return {
      summary,
      question: written ?? PULL_ASK.thatStep,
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
          : (written ??
            (pull.hadFixer ? QUESTION.sendBack : QUESTION.sendFirst)),
        answers: [actButton("answer", BUTTON.fix, fix)],
        covers: ["fix"],
      },
    close_pull_request: () => ({
      summary,
      question: ignores ? ask.question : QUESTION.close_pull_request,
      answers: [
        actButton("answer", ignores ? BUTTON.ignore : BUTTON.close, {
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
    summary,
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
  const about = pull.change ?? ""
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
    until: pull.goesOnAt
      ? {
          words:
            at.reason === "update_age" || at.reason === "rule_time"
              ? CARD_UNTIL.update
              : CARD_UNTIL.fixer,
          at: pull.goesOnAt,
        }
      : null,
    ...(asked.question && asked.quote ? { quote: asked.quote } : {}),
    question: asked.question,
    whyYou: asked.question
      ? // Its fixer's question is its issue's.
        pull.fixRun?.working && !pull.fixer?.permission && issue?.question
        ? issue.whyYou
        : pull.whyYou
      : null,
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
          ...button("fix", () => {
            if (fix) return actButton("fix", BUTTON.fix, fix)
            // Its issue's fix goes on with the work that is there.
            if (pull.issue?.open) {
              return pull.onIssue && !pull.fixRun?.working
                ? issue?.actions.find(({ kind }) => kind === "fix")
                : null
            }
            const back = sendBack(pull)
            return back && actButton("fix", BUTTON.fix, back)
          }),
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
