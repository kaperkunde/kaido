import { FINDING } from "@/lib/strings/findings"
import type { AskOption } from "@/lib/core/contracts/ask"
import type { AccessCard } from "@/lib/core/fix/access"
import type { Move } from "@/lib/core/fix/handover"
import type { HeldChange } from "@/lib/core/fix/unfiled"
import type { Decision } from "@/lib/core/contracts/verdict"
import { why, type WhyYou } from "@/lib/core/contracts/why-you"
import { landing, type DeliveryRepo } from "@/lib/core/fix/delivery"
import type { QueueItem } from "@/lib/core/issues/overview"
import { shortRepo } from "@/lib/core/issues/labels"
import { stateView } from "@/lib/core/state/issue"
import type { IssueState } from "@/lib/core/state/read"
import type { Reason } from "@/lib/core/state/types"
import { callQuestion, shown } from "@/lib/core/pcp/shown"
import { paths } from "@/lib/core/urls"
import {
  BUTTON,
  CLOSE_DIALOG,
  CONFIRM,
  OLD_QUESTIONS,
  QUESTION,
  REPO_DIALOG,
  SUMMARY,
  THEN,
} from "@/lib/strings/cards"
import { ACCESS } from "@/lib/strings/access"
import { PCP } from "@/lib/strings/pcp"
import { RELEASE } from "@/lib/strings/findings"
import { FIXERS } from "@/lib/strings/fixers"
import { READS } from "@/lib/strings/reads"
import { TRY_AGAIN } from "@/lib/strings/state"
import { WHY_ISSUE, WHY_PULL } from "@/lib/strings/why-you"

import type { Act, CardButton, CardView, Choice, Confirm, Copy } from "./types"
import {
  firstSentences,
  joined,
  questionProblem,
  shortLabel,
  summaryOr,
  threeOf,
} from "./words"

/** The card of an issue, from what is stored: no reading, no writing. */

export type ToolAsk = {
  id: string
  tool: string
  /** Whether it only reads, as PCP says. */
  tier: string
  args: string
  /** What it does, in the fixer's words. */
  does: string | null
  why: string
  pcpUrl: string | null
  eachTime: keyof typeof PCP.eachTime | null
  private: boolean | null
}

export type AccessAsk = Pick<
  AccessCard,
  "repo" | "repoPrivate" | "allPrivate"
> & {
  asks: Pick<
    AccessCard["asks"][number],
    "id" | "kind" | "name" | "why" | "private" | "tier"
  >[]
}

export type PermissionAsked = {
  runId: string
  wants: string | null
  why: string | null
  sessionUrl: string | null
}

export type LiveRun = {
  /** Its session was there before. */
  began: boolean
  /** The branch it merges into by itself, or null. */
  into: string | null
  /** What stopped it from starting. */
  blockedOn: string | null
  /** What it waits for outside the code, in its session's words. */
  outside: string | null
  /** Of its batch, where it is in one. */
  batch: string | null
}

export type IssueCardFacts = {
  item: QueueItem
  state: IssueState
  /** In triage's words, else the start of the first report. */
  about: string
  deliveries: Record<string, DeliveryRepo>
  tool: ToolAsk | null
  /** All that its run asks for beside what it has. */
  access: AccessAsk | null
  permission: PermissionAsked | null
  /** Where the fixer has worked on it. */
  fixedIn: string | null
  /** A fix would have nothing to go on with now. */
  busy: boolean
  /** What the fixer asked for elsewhere, and cannot have as things are. */
  blocked?: (Move & { warning: string | null }) | HeldChange | null
  /** The app that a suggested repository belongs to, where it is another. */
  move: { repoId: string; app: string; warning: string | null } | null
  /** The setting that alone has a person asked: where it is, and for what. */
  ahead?: { from: string[]; to: string } | null
  /** Where a person sets up what a merged fix still needs. */
  setUp?: string | null
  /** A model is set up, and nobody has the issue in hand. */
  mayTriage: boolean
  /** The fix run that counts. */
  run: {
    sessionUrl: string | null
    prUrl: string | null
    github: boolean
    /** Why it did not get there. */
    why: string | null
  } | null
  /** The run that can be tried again, and where: more than one provider. */
  retry?: { runId: string; providers: { id: string; name: string }[] } | null
  /** The fix run that is not over: what its wait is about. */
  live?: LiveRun | null
  /** Its first fix has yet to start, and reads every comment then. */
  inLine: boolean
  copy: Copy | null
  /** Of its pull request, where that is what waits. */
  pull: CardView | null
  /** The pull request that a new version waits for. */
  release?: { repoId: string; repo: string; number: number } | null
  /** The last run of the workflow on a main branch that it is about. */
  mainRun?: string | null
}

export const actButton = (
  kind: CardButton["kind"],
  label: string,
  act: Act,
  confirm?: Confirm,
): CardButton => ({ kind, label, act, ...(confirm ? { confirm } : {}) })

export const https = (url: string | null | undefined) =>
  url?.startsWith("https://") ? url : null

/** Of a tool call. A person says yes to exactly what is sent. */
export function toolQuestion(call: ToolAsk) {
  const page = https(call.pcpUrl)
  const open =
    call.private === true
      ? null
      : call.private === false
        ? PCP.publicRepo
        : PCP.maybePublicRepo
  const whole = {
    text: [open, CONFIRM.wholeCall(shown(call.tool))]
      .filter(Boolean)
      .join("\n\n"),
    whole: call.args,
  }
  const allow = (always: boolean) => ({
    do: "tool" as const,
    callId: call.id,
    always,
  })
  return {
    summary: threeOf(
      SUMMARY.fixerSays(firstSentences(call.why, 2)),
      call.tier in SUMMARY.call
        ? SUMMARY.call[call.tier as keyof typeof SUMMARY.call]
        : SUMMARY.call.unknown,
    ),
    question: callQuestion(call),
    sends: call.args,
    answers: page
      ? [actButton("answer", BUTTON.openPcp, { do: "open", url: page })]
      : [
          actButton("answer", BUTTON.allowOnce, allow(false), {
            ...whole,
            yes: BUTTON.allowOnce,
          }),
          ...(call.eachTime
            ? []
            : [
                actButton("answer", BUTTON.allowAlways, allow(true), {
                  ...whole,
                  text: `${CONFIRM.always}\n\n${whole.text}`,
                  yes: BUTTON.allowAlways,
                }),
              ]),
          actButton("answer", BUTTON.dontAllow, {
            do: "decline",
            callId: call.id,
          }),
        ],
  }
}

/** Of a repository or a tool: one question, however many it asks for. */
export function accessQuestion(access: AccessAsk) {
  type One = AccessAsk["asks"][number]
  const names = (asks: One[], kind: One["kind"]) =>
    asks.filter((one) => one.kind === kind).map(({ name }) => name)
  const { asks } = access
  const allow = (given: One[]) => ({
    act: { do: "access" as const, ids: given.map(({ id }) => id) },
    confirm: confirmed(given),
  })
  // What a person has to know of these before they say yes.
  function confirmed(given: One[]): Confirm | undefined {
    const tools = names(given, "tool")
    const writes = given.filter((one) => one.tier && one.tier !== "read")
    const hidden = given.filter(
      (one) => one.kind === "repository" && one.private !== false,
    )
    const text = [
      // The summary has no room for every reason.
      given.length > 1
        ? given.map(({ name, why }) => `${name}: ${why}`).join("\n")
        : null,
      hidden.length > 0 && access.repoPrivate !== true
        ? READS.warning(names(hidden, "repository"), access.repo)
        : null,
      tools.length > 0 ? ACCESS.anyArguments(tools) : null,
      writes.length > 0 ? ACCESS.changes(names(writes, "tool")) : null,
      tools.length > 0 && access.allPrivate !== true
        ? access.allPrivate === false
          ? PCP.publicRepo
          : PCP.maybePublicRepo
        : null,
    ].filter((line) => line !== null)
    return text.length > 0
      ? { text: text.join("\n\n"), yes: ACCESS.allow }
      : undefined
  }
  const many = asks.length > 1
  const all = allow(asks)
  return {
    summary: threeOf(
      ACCESS.summary(names(asks, "repository"), names(asks, "tool")),
      asks.map(({ why }) => why).join(" "),
    ),
    question: ACCESS.question(many),
    answers: [
      actButton(
        "answer",
        many ? ACCESS.allowAll : ACCESS.allow,
        all.act,
        all.confirm,
      ),
      ...(many
        ? [
            {
              kind: "answer" as const,
              label: ACCESS.oneByOne,
              choose: {
                title: ACCESS.which,
                options: asks.map((one) => ({
                  label: one.name,
                  ...allow([one]),
                })),
              },
            },
          ]
        : []),
      actButton("answer", ACCESS.dontAllow, {
        do: "no_access",
        ids: asks.map(({ id }) => id),
      }),
    ],
  }
}

export function permissionQuestion(asked: PermissionAsked, pull: boolean) {
  const session = https(asked.sessionUrl)
  return {
    summary: threeOf(SUMMARY.permission(asked.wants), asked.why ?? ""),
    question: QUESTION.permission,
    answers: [
      actButton("answer", BUTTON.without, {
        do: "without",
        runId: asked.runId,
      }),
      ...(session
        ? [
            actButton("answer", BUTTON.openSession, {
              do: "open",
              url: session,
            }),
          ]
        : []),
      actButton("answer", BUTTON.stop, {
        do: "stop",
        runId: asked.runId,
        pull,
      }),
    ],
  }
}

export type Asked = {
  summary: string
  quote?: CardView["quote"]
  question: string | null
  sends?: string
  answers: CardButton[]
  /** Of the row, what these answers do already. */
  covers: CardButton["kind"][]
}

/**
 * What can only be answered somewhere else, or not at all from here: the way
 * there, else to put it on hold. So nothing waits for a person without a
 * question.
 */
export function elsewhere({
  reason,
  about,
  sessionUrl,
  prUrl,
  github,
  hold,
}: {
  reason: Reason
  about: string
  sessionUrl: string | null
  prUrl: string | null
  github: boolean
  hold: Act
}): Asked {
  const go = (
    know: string,
    question: string,
    label: string,
    url: string,
  ): Asked => ({
    summary: threeOf(about, know),
    question,
    answers: [actButton("answer", label, { do: "open", url })],
    covers: [],
  })
  const session = https(sessionUrl)
  const page = https(prUrl)
  if (reason === "signed_out") {
    return go(
      SUMMARY.signedOut,
      QUESTION.signIn,
      BUTTON.openSettings,
      paths.settings("fixer"),
    )
  }
  if ((reason === "session" || reason === "permission") && session) {
    return go(SUMMARY.session, QUESTION.session, BUTTON.openSession, session)
  }
  if (["merge", "blocked_merge", "question"].includes(reason) && page) {
    return go(
      SUMMARY.noPull,
      github ? QUESTION.onGithub : QUESTION.onForge,
      BUTTON.openPull,
      page,
    )
  }
  return {
    summary: threeOf(about, SUMMARY.blocked),
    question: QUESTION.hold,
    answers: [actButton("answer", BUTTON.hold, hold)],
    covers: ["hold"],
  }
}

const CLOSES = {
  close_fixed: "fixed",
  close_wont_fix: "wont_fix",
  close_not_a_bug: "not_a_bug",
  close_spam: "spam",
} as const

const isClose = (action: string): action is keyof typeof CLOSES =>
  action in CLOSES

type Read = { repo: string; private: boolean | null }

/** What is private may leak into a fix that is not. Not known counts as may. */
function leakConfirm(
  { item }: IssueCardFacts,
  repoId: string,
  reads: Read[],
  before?: Confirm,
): { confirm?: Confirm } {
  const repo = item.fixRepos.find(({ id }) => id === repoId)
  const leaks = reads.filter((read) => read.private !== false)
  if (!repo || repo.private === true || leaks.length === 0) {
    return before ? { confirm: before } : {}
  }
  const warning = READS.warning(
    leaks.map((read) => read.repo),
    repo.fullName,
  )
  return {
    confirm: {
      ...before,
      text: [before?.text, warning].filter(Boolean).join("\n\n"),
      yes: before?.yes ?? BUTTON.fix,
    },
  }
}

/** How a fix in this repository goes: its act, and what is asked before. */
function fixIn(
  facts: IssueCardFacts,
  repoId: string,
  picked?: "pr" | "merge_dev",
): Omit<Choice, "label"> {
  const { item, deliveries } = facts
  const { number, recommended, askedBy } = item
  const suggested =
    recommended?.kind === "fix" && recommended.repoId === repoId
      ? recommended
      : null
  const asked = askedBy?.repoId === repoId ? askedBy : null
  const setup = deliveries[repoId] ?? {
    strategy: "pr" as const,
    targetBranch: null,
    rulesChooseDelivery: false,
  }
  // A suggestion's delivery first: a trusted request's never merges.
  const lands = landing(
    setup,
    picked ??
      suggested?.delivery ??
      (asked && asked.strategy !== "branch_only" ? asked.strategy : undefined),
  )
  const choosable = item.fixRepos.find((repo) => repo.id === repoId)?.delivery
  const delivery = lands === "branch_only" ? undefined : lands
  // Not again for a run that goes on.
  const goesOn = facts.fixedIn === repoId || asked?.resumes === true
  const merges =
    lands === "merge_dev" && !goesOn
      ? {
          text: CONFIRM.mergeInto(setup.targetBranch ?? "dev"),
          yes: BUTTON.fix,
        }
      : undefined
  const confirm = leakConfirm(
    facts,
    repoId,
    suggested ? item.reads : [],
    merges,
  )
  return {
    act:
      suggested && !item.question && facts.state.reason === "question"
        ? {
            do: "approve",
            number,
            recommendation: item.recommendation,
            ...(choosable && delivery ? { delivery } : {}),
          }
        : {
            do: "decide",
            number,
            decision: {
              kind: "fix",
              repoId,
              ...(delivery ? { delivery } : {}),
            },
          },
    ...confirm,
  }
}

const repoName = (facts: IssueCardFacts, id: string) =>
  shortRepo(facts.item.fixRepos.find((repo) => repo.id === id)?.fullName ?? "")

/** Fix, or one of the repositories where nothing says which. */
function fixButton(
  facts: IssueCardFacts,
  kind: "fix" | "answer",
  /** An answer that goes with it. */
  answer?: { label: string; notes: string },
): CardButton | null {
  const { item, fixedIn } = facts
  const label = answer?.label ?? BUTTON.fix
  const { recommended, askedBy, fixRepos } = item
  if (item.appUndecided || fixRepos.length === 0) return null
  const wanted = [
    item.question ? askedBy?.repoId : null,
    recommended?.kind === "fix" ? recommended.repoId : null,
    fixedIn,
  ].find((id) => fixRepos.some((repo) => repo.id === id))
  const one = wanted ?? (fixRepos.length === 1 ? fixRepos[0]!.id : null)
  const choice = (repoId: string): Omit<Choice, "label"> => {
    const how = fixIn(facts, repoId)
    return answer && how.act.do === "decide"
      ? { ...how, act: { ...how.act, notes: answer.notes } }
      : how
  }
  if (one) return { kind, label, ...choice(one) }
  return {
    kind,
    label,
    choose: {
      title: REPO_DIALOG.title,
      options: fixRepos.map((repo) => ({
        label: repoName(facts, repo.id),
        ...choice(repo.id),
      })),
    },
  }
}

const closeButton = ({ item }: IssueCardFacts): CardButton => {
  const { number } = item
  const as = (reason: "wont_fix" | "not_a_bug" | "fixed" | "spam"): Choice => ({
    label: CLOSE_DIALOG[reason],
    act: { do: "decide", number, decision: { kind: "close", reason } },
  })
  return {
    kind: "close",
    label: BUTTON.close,
    choose: {
      title: CLOSE_DIALOG.title,
      options: [
        as("wont_fix"),
        as("not_a_bug"),
        as("fixed"),
        as("spam"),
        {
          label: CLOSE_DIALOG.duplicate,
          act: {
            do: "decide",
            number,
            // The number goes in when it is pressed.
            decision: {
              kind: "duplicate",
              duplicateOf: item.maybeDuplicateOf ?? 1,
            },
          },
          number: {
            label: CLOSE_DIALOG.number,
            value: item.maybeDuplicateOf,
          },
        },
      ],
    },
  }
}

/** Beside Try again: at which provider, where there is a choice. */
const retryButtons = ({ retry }: IssueCardFacts): CardButton[] =>
  retry
    ? [
        {
          kind: "answer",
          label: FIXERS.tryAt,
          choose: {
            title: FIXERS.tryAtTitle,
            options: retry.providers.map(({ id, name }) => ({
              label: name,
              act: { do: "retry", runId: retry.runId, provider: id },
            })),
          },
        },
      ]
    : []

/** The same yes, for every such change from now on. */
function aheadButton(
  { ahead }: IssueCardFacts,
  button: CardButton | undefined,
): CardButton[] {
  if (!ahead || !button?.act || button.act.do !== "approve") return []
  return [
    actButton(
      "answer",
      BUTTON.allowAlways,
      { ...button.act, allowAhead: true },
      {
        text: [
          CONFIRM.ahead(ahead.from.map(shortRepo), shortRepo(ahead.to)),
          button.confirm?.text,
        ]
          .filter(Boolean)
          .join("\n\n"),
        yes: BUTTON.allowAlways,
      },
    ),
  ]
}

const isFixed = (decision: Decision | null) =>
  decision?.kind === "close" && decision.reason === "fixed"

/** Kaido's question for what it suggests, with the button that answers it. */
function suggested(facts: IssueCardFacts): {
  question: string
  button: CardButton
  alternative?: CardButton
  covers: CardButton["kind"][]
} | null {
  const { item, move } = facts
  const { number, recommended, recommendation } = item
  const approve = (label: string): CardButton =>
    actButton("answer", label, { do: "approve", number, recommendation })
  switch (recommended?.kind) {
    case "fix": {
      if (move) {
        return {
          question: QUESTION.move(move.app),
          button: actButton(
            "answer",
            BUTTON.move(move.app),
            {
              do: "move",
              number,
              repoId: move.repoId,
              ...(move.warning ? { acceptPublic: true } : {}),
            },
            move.warning
              ? { text: move.warning, yes: BUTTON.move(move.app) }
              : undefined,
          ),
          covers: [],
        }
      }
      const button = fixButton(facts, "answer")
      const id = recommended.repoId
      const repo = facts.deliveries[id]
      if (
        button?.act?.do === "approve" &&
        repo?.targetBranch &&
        button.act.delivery &&
        facts.fixedIn !== id &&
        !item.askedBy?.resumes
      ) {
        const option = (pick: "pr" | "merge_dev"): CardButton => ({
          kind: "answer",
          label:
            pick === "pr" ? BUTTON.fixPr : BUTTON.fixMerge(repo.targetBranch!),
          ...fixIn(facts, id, pick),
        })
        const merge = button.act.delivery === "merge_dev"
        return {
          question: QUESTION.fix,
          button: option(merge ? "merge_dev" : "pr"),
          alternative: option(merge ? "pr" : "merge_dev"),
          covers: ["fix"],
        }
      }
      return (
        button && {
          question:
            item.ask?.question === TRY_AGAIN.question
              ? QUESTION.tryAgain
              : QUESTION.fix,
          button,
          covers: ["fix"],
        }
      )
    }
    case "close": {
      const action = `close_${recommended.reason}` as keyof typeof CLOSES
      return {
        question: QUESTION[action],
        button: approve(BUTTON.closeAs[recommended.reason]),
        covers: ["close"],
      }
    }
    case "ask":
      return {
        question: QUESTION.ask_reporter,
        button: approve(BUTTON.askReporter),
        covers: [],
      }
    case "duplicate":
      return {
        question: recommended.reopen
          ? QUESTION.reopen(recommended.duplicateOf)
          : QUESTION.duplicate(recommended.duplicateOf),
        button: approve(
          recommended.reopen
            ? BUTTON.reopenOther(recommended.duplicateOf)
            : BUTTON.sameAs(recommended.duplicateOf),
        ),
        covers: [],
      }
    case "hold":
      if (recommended.waitsForPull) {
        const { repo, number: pull } = recommended.waitsForPull
        return {
          question: QUESTION.waitForPull(shortRepo(repo), pull),
          button: approve(BUTTON.waitForPull(shortRepo(repo), pull)),
          covers: [],
        }
      }
      return recommended.waitsFor
        ? {
            question: QUESTION.waitFor(recommended.waitsFor),
            button: approve(BUTTON.waitFor(recommended.waitsFor)),
            covers: [],
          }
        : {
            question: QUESTION.hold,
            button: actButton("answer", BUTTON.hold, { do: "hold", number }),
            covers: ["hold"],
          }
    default:
      return null
  }
}

/** The button of an answer that a session or triage wrote. */
function answerButton(
  facts: IssueCardFacts,
  { action, answer }: AskOption,
): CardButton | null {
  const { item } = facts
  const { number } = item
  const decide = (label: string, decision: Decision) =>
    actButton("answer", label, { do: "decide", number, decision })
  if (isClose(action)) {
    const reason = CLOSES[action]
    return decide(BUTTON.closeAs[reason], { kind: "close", reason })
  }
  if (action !== "comment" || !answer) return null
  const label = shortLabel(answer)
  const button =
    fixButton(facts, "answer", { label, notes: answer }) ??
    actButton("answer", label, { do: "say", number, text: answer })
  // What is sent is always seen first.
  if (label === answer || button.choose) return button
  const { confirm } = button
  return {
    ...button,
    confirm: {
      text: joined([answer, confirm?.text]),
      yes: confirm?.yes ?? BUTTON.send,
    },
  }
}

/** All that would be filed, and where. */
const quoteOf = ({ repository, text }: HeldChange) => ({
  label: FINDING.gets(repository),
  text,
})

const fileButton = (change: HeldChange, label: string): CardButton => {
  const { findingId, enableRepoId } = change
  return enableRepoId
    ? actButton(
        "answer",
        FINDING.enableFile,
        { do: "file", findingId, enableRepoId },
        { text: change.text, yes: FINDING.enableFile },
      )
    : actButton("answer", label, { do: "file", findingId })
}

/** Closing an issue drops what its merged fix still needs elsewhere: said first. */
function dropping(
  { item: { unfiled } }: IssueCardFacts,
  button: CardButton,
): CardButton {
  if (!unfiled) return button
  const add = <T extends { act: Act; confirm?: Confirm }>(one: T): T =>
    one.act.do === "decide" && one.act.decision.kind === "close"
      ? {
          ...one,
          confirm: {
            text: joined([one.confirm?.text, FINDING.drops(unfiled)]),
            yes: one.confirm?.yes ?? BUTTON.close,
          },
        }
      : one
  return button.choose
    ? {
        ...button,
        choose: { ...button.choose, options: button.choose.options.map(add) },
      }
    : add(button)
}

/** The fix is merged, and only a change elsewhere is left, which is not filed. */
function filing(
  facts: IssueCardFacts,
  change: NonNullable<QueueItem["unfiled"]>,
): Asked {
  const { item, about, setUp } = facts
  const { repository, title, reason, fileable, enableRepoId, more } = change
  return {
    summary: threeOf(
      about,
      joined([TRY_AGAIN.needs(repository, firstSentences(title, 1)), reason]),
    ),
    quote: quoteOf(change),
    question: fileable
      ? FINDING.fileQuestion({ enables: enableRepoId !== null, closes: !more })
      : QUESTION.close_fixed,
    answers: [
      ...(fileable
        ? [fileButton(change, more ? FINDING.fileOne : FINDING.fileClose)]
        : []),
      actButton("answer", FINDING.closeWithout, {
        do: "decide",
        number: item.number,
        decision: { kind: "close", reason: "fixed" },
      }),
      ...(setUp
        ? [
            actButton("answer", BUTTON.openFixSetup, {
              do: "open",
              url: setUp,
            }),
          ]
        : []),
    ],
    covers: ["close"],
  }
}

/** The fix is merged, and only a person can do what is left. */
const byHand = ({ item, about }: IssueCardFacts, steps: string): Asked => ({
  summary: threeOf(about, item.ask?.why ?? TRY_AGAIN.stepShort),
  quote: { label: TRY_AGAIN.steps, text: steps },
  question: item.ask?.question ?? TRY_AGAIN.stepDone,
  answers: [
    actButton("answer", BUTTON.stepDone, {
      do: "decide",
      number: item.number,
      decision: { kind: "close", reason: "fixed" },
    }),
    actButton("answer", BUTTON.leaveStep, { do: "hold", number: item.number }),
  ],
  covers: ["hold"],
})

/** What a verdict that waits asks. */
function questioned(facts: IssueCardFacts): Asked {
  const { item, about, move } = facts
  const { ask, recommended, asks, reads } = item
  const { blocked } = facts
  if (blocked) {
    if ("findingId" in blocked) {
      const { fileable, enableRepoId, reason, title } = blocked
      return {
        summary: joined([reason ?? blocked.why, title]),
        quote: quoteOf(blocked),
        question: fileable
          ? enableRepoId
            ? FINDING.changeQuestion
            : FINDING.separateQuestion
          : QUESTION.hold,
        answers: fileable
          ? [fileButton(blocked, FINDING.file)]
          : [
              actButton("answer", BUTTON.hold, {
                do: "hold",
                number: item.number,
              }),
            ],
        covers: fileable ? ["fix"] : ["fix", "hold"],
      }
    }
    const { warning, name, app, repoId, off } = blocked
    const label = off ? FINDING.enableMove : BUTTON.move(app ?? shortRepo(name))
    return {
      summary: FINDING.moveHere(blocked),
      question: FINDING.moveQuestion(blocked),
      answers: [
        actButton(
          "answer",
          label,
          {
            do: "approve",
            number: item.number,
            recommendation: item.recommendation,
            ...(off ? { enableRepoId: repoId } : {}),
            ...(warning ? { acceptPublic: true } : {}),
          },
          warning ? { text: warning, yes: label } : undefined,
        ),
      ],
      covers: ["fix"],
    }
  }
  if (item.byHand && !item.question) return byHand(facts, item.byHand)
  if (item.unfiled && item.ask && !item.question && isFixed(recommended)) {
    return filing(facts, item.unfiled)
  }
  const own = suggested(facts)
  const names = (rows: { repo: string }[]) => rows.map(({ repo }) => repo)
  // A question that does not fit is told, and Kaido asks for the first answer.
  const unfit = item.question && ask !== null && questionProblem(ask.question)
  const said = ask ? summaryOr(ask.summary, about) : about
  const known = joined([
    unfit ? ask.question : null,
    recommended?.kind === "ask"
      ? SUMMARY.toReporter(recommended.question)
      : null,
    !item.question && recommended?.kind === "fix" && reads.length > 0
      ? SUMMARY.reads(names(reads))
      : null,
    item.question && asks.length > 0 ? SUMMARY.asksToRead(names(asks)) : null,
    item.fixRepos.length === 0 && !item.appUndecided
      ? SUMMARY.fixingOff(item.appName)
      : null,
    // Why a fix failed, or a session's reason. Triage's own is on the page.
    ask?.why,
  ])
  const summary = threeOf(said, known)
  if (!ask) return { summary, question: null, answers: [], covers: [] }

  if (!item.question) {
    const asksRest = own && !move && TRY_AGAIN.asksRest(ask.question)
    // Its words count while the button still answers them. What is left of an
    // issue is named in a sentence ahead of the question (`askAboutRest`).
    const written =
      own &&
      !move &&
      (asksRest || !questionProblem(ask.question)) &&
      !OLD_QUESTIONS.includes(ask.question)
        ? ask.question
        : null
    return {
      summary,
      question: own && (written ?? own.question),
      answers: [
        ...(own ? [own.button] : []),
        ...(own?.alternative ? [own.alternative] : []),
        ...(asksRest
          ? [
              actButton("answer", BUTTON.closeRest, {
                do: "decide",
                number: item.number,
                decision: { kind: "close", reason: "fixed" },
              }),
            ]
          : []),
        ...aheadButton(facts, own?.button),
        ...(facts.setUp
          ? [
              actButton("answer", BUTTON.openFixSetup, {
                do: "open",
                url: facts.setUp,
              }),
            ]
          : []),
        ...(own && !move && ask.question === TRY_AGAIN.question
          ? retryButtons(facts)
          : []),
        ...ask.options.flatMap((option) =>
          option.action === "comment"
            ? (answerButton(facts, option) ?? [])
            : [],
        ),
      ],
      covers: own?.covers ?? [],
    }
  }

  const given = asks.length > 0 ? names(asks) : null
  const gives =
    given && item.fixRepos.length > 0
      ? withReads(
          facts,
          fixButton(facts, "answer", {
            label: BUTTON.giveRead,
            notes: READS.given(given),
          }),
          [...reads, ...asks],
        )
      : null
  const options = [ask.recommended, ...ask.options]
  const [first] = options
  const answers = options.flatMap((option) => answerButton(facts, option) ?? [])
  // To put it on hold is in the row, unless it is the answer.
  const holds = first?.action === "hold"
  if (own && move) {
    // The fixer found that all of it belongs there.
    return {
      summary,
      question: own.question,
      answers: [own.button],
      covers: [],
    }
  }
  return {
    summary,
    question: !unfit
      ? ask.question
      : first && first.action !== "comment" && first.action in QUESTION
        ? (QUESTION[first.action as "hold" | keyof typeof CLOSES] as string)
        : QUESTION.unclear,
    answers: [
      ...(gives ? [gives] : []),
      ...(holds
        ? [
            actButton("answer", BUTTON.hold, {
              do: "hold",
              number: item.number,
            }),
          ]
        : []),
      ...answers,
    ],
    covers: holds ? ["hold"] : isClose(first?.action ?? "") ? ["close"] : [],
  }
}

function withReads(
  facts: IssueCardFacts,
  button: CardButton | null,
  reads: (Read & { why: string | null })[],
): CardButton | null {
  const given = [
    ...new Map(reads.map((read) => [read.repo, read])).values(),
  ].map(({ repo, why }) => ({ repo, ...(why ? { why } : {}) }))
  const add = <T extends { act: Act; confirm?: Confirm }>(one: T): T =>
    one.act.do === "decide" && one.act.decision.kind === "fix"
      ? {
          ...one,
          ...leakConfirm(facts, one.act.decision.repoId, reads, one.confirm),
          act: { ...one.act, decision: { ...one.act.decision, reads: given } },
        }
      : one
  if (!button) return null
  return button.choose
    ? {
        ...button,
        choose: { ...button.choose, options: button.choose.options.map(add) },
      }
    : add(button)
}

/** Which app: the suggested one first. */
function appQuestion({ item }: IssueCardFacts): Asked {
  const { appChoice, number } = item
  const apps = appChoice?.apps ?? []
  const sorted = [
    ...apps.filter(({ slug }) => slug === appChoice?.suggested),
    ...apps.filter(({ slug }) => slug !== appChoice?.suggested),
  ]
  const choice = ({ slug, name }: { slug: string; name: string }): Choice => ({
    label: name,
    act: { do: "app", number, app: slug },
  })
  return {
    summary: joined([appChoice?.reason]),
    question: QUESTION.app,
    // All of them, as nothing says better which it is.
    answers: sorted.map((app): CardButton => ({
      kind: "answer",
      ...choice(app),
    })),
    covers: [],
  }
}

const sentence = (text: string) => joined([text])

/** What it does once its wait is over, or null where nothing is to say. */
function thenOf({ state, live }: IssueCardFacts): string | null {
  // Its pull request says that, on its own card.
  if (state.pull) return null
  const began = live?.began ?? false
  switch (state.reason) {
    case "reporter":
      return THEN.answer(state.owner)
    case "machine":
    case "tests":
    case "test_turn":
      return live ? (live.batch ?? THEN.checks(live.into)) : null
    case "merge_turn":
      return THEN.mergeTurn
    case "fix_limit":
      return THEN.place(began)
    case "usage":
      return THEN.usage(began)
    case "cannot_start":
      return live?.blockedOn ? THEN.stopped(sentence(live.blockedOn)) : null
    case "outside":
      return live?.outside ? THEN.outside(sentence(live.outside)) : null
    case "issue":
    case "release":
    case "package":
    case "pull_request":
    case "fixer_paused":
    case "fixing_off":
      return live ? THEN.fixer(began) : THEN.triage
    default:
      return null
  }
}

function askedOf(facts: IssueCardFacts): Asked {
  const { state, about, item } = facts
  const none = { question: null, answers: [], covers: [] }
  if (state.state === "waiting" || state.state === "fixing") {
    return { summary: threeOf(about, thenOf(facts) ?? ""), ...none }
  }
  if (state.state !== "needs_you") return { summary: about, ...none }
  const other = () =>
    elsewhere({
      reason: state.reason,
      about,
      sessionUrl: facts.run?.sessionUrl ?? null,
      prUrl: facts.run?.prUrl ?? null,
      github: facts.run?.github ?? true,
      hold: { do: "hold", number: item.number },
    })
  switch (state.reason) {
    case "app":
      return appQuestion(facts)
    case "permission":
      return facts.permission
        ? { ...permissionQuestion(facts.permission, false), covers: [] }
        : other()
    case "access":
      return facts.access
        ? { ...accessQuestion(facts.access), covers: [] }
        : other()
    case "tool":
      return facts.tool ? { ...toolQuestion(facts.tool), covers: [] } : other()
    case "question": {
      const asked = questioned(facts)
      return asked.question ? asked : other()
    }
    case "failed":
    case "stopped":
    case "no_pull_request":
    case "reopened": {
      const button = fixButton(facts, "answer")
      return button
        ? {
            summary: threeOf(about, facts.run?.why ?? ""),
            question: QUESTION.tryAgain,
            answers: [button, ...retryButtons(facts)],
            covers: ["fix"],
          }
        : {
            summary: threeOf(
              about,
              joined([facts.run?.why, SUMMARY.fixingOff(item.appName)]),
            ),
            question: QUESTION.hold,
            answers: [
              actButton("answer", BUTTON.hold, {
                do: "hold",
                number: item.number,
              }),
            ],
            covers: ["hold"],
          }
    }
    default:
      return other()
  }
}

/** Why a person is asked that, where its pull request does not say so. */
function whyIssue({ state, item, tool, run }: IssueCardFacts): WhyYou {
  switch (state.reason) {
    case "app":
      return why(WHY_ISSUE.app)
    case "permission":
      return why(WHY_ISSUE.permission)
    case "access":
      return why(WHY_ISSUE.access)
    case "tool":
      return why(tool?.eachTime ? PCP.eachTime[tool.eachTime] : WHY_ISSUE.tool)
    case "question":
      return item.whyYou ?? why(WHY_ISSUE.unknown)
    case "failed":
    case "stopped":
    case "no_pull_request":
      return why(WHY_ISSUE.ended)
    case "reopened":
      return why(WHY_ISSUE.reopened)
    case "session":
      return why(WHY_ISSUE.session)
    case "signed_out":
      return why(WHY_ISSUE.signedOut)
    default:
      return why(run?.github === false ? WHY_PULL.forge : WHY_ISSUE.stuck)
  }
}

/** What of the row the answers of its pull request do already. */
const COVERS: Partial<Record<Act["do"], CardButton["kind"]>> = {
  merge: "merge",
  close_pull: "close",
  hold_pull: "hold",
}

export function issueCard(facts: IssueCardFacts): CardView {
  const { item, state, pull, release } = facts
  const { number } = item
  // Its pull request waits: what that one asks is what the issue asks.
  const from = state.pull && state.state !== "on_hold" ? pull : null
  const asked: Asked =
    from?.question && state.state === "needs_you"
      ? {
          summary: from.summary,
          quote: from.quote,
          question: from.question,
          answers: from.answers,
          covers: from.answers.flatMap(({ act }) =>
            act?.do === "merge" && act.fix
              ? ("fix" as const)
              : ((act && COVERS[act.do]) ?? []),
          ),
        }
      : from && ["waiting", "fixing"].includes(state.state)
        ? { ...askedOf(facts), summary: from.summary || facts.about }
        : askedOf(facts)
  const covers = new Set(asked.covers)
  const button = (
    kind: CardButton["kind"],
    make: () => CardButton | null | undefined,
  ): CardButton[] => {
    const made = covers.has(kind) ? null : make()
    return made ? [dropping(facts, made)] : []
  }
  const done = state.state === "done"
  const mainRun = https(facts.mainRun)
  const actions: CardButton[] = done
    ? [actButton("reopen", BUTTON.reopen, { do: "reopen", number })]
    : [
        ...button("merge", () =>
          from?.actions.find(({ kind }) => kind === "merge"),
        ),
        ...button("triage", () =>
          facts.mayTriage && !item.appUndecided && state.state !== "triage"
            ? actButton("triage", BUTTON.triage, { do: "triage", number })
            : null,
        ),
        ...button("fix", () => {
          if (state.state === "fixing" || facts.busy) return null
          // Its pull request is in the fixer's queue already.
          if (state.reason === "fix_limit") return null
          // The pull request's own Fix knows what is to be put right.
          const own = from?.actions.find(
            ({ kind, act }) => kind === "fix" && act?.do === "merge",
          )
          return own ?? fixButton(facts, "fix")
        }),
        ...button("close", () => closeButton(facts)),
        ...button("hold", () =>
          state.state === "on_hold"
            ? actButton("resume", BUTTON.resume, { do: "resume", number })
            : actButton("hold", BUTTON.hold, { do: "hold", number }),
        ),
        ...(mainRun
          ? [actButton("run", BUTTON.openRun, { do: "open", url: mainRun })]
          : []),
      ]
  return {
    of: "issue",
    key: `issue-${number}`,
    name: item.appUndecided ? `#${number}` : `${item.appName} #${number}`,
    href: paths.issue(number),
    badge: item.severity
      ? { severity: item.severity }
      : item.kind
        ? { kind: item.kind }
        : null,
    title: item.title,
    state: stateView(state),
    summary: asked.summary,
    ...(release
      ? {
          link: {
            words: RELEASE.asks,
            label: `${shortRepo(release.repo)} PR ${release.number}`,
            href: paths.pull(release.repoId, release.number),
          },
        }
      : {}),
    ...(asked.question && asked.quote ? { quote: asked.quote } : {}),
    question: asked.question,
    whyYou: !asked.question
      ? null
      : from?.question
        ? from.whyYou
        : whyIssue(facts),
    ...(asked.sends ? { sends: asked.sends } : {}),
    answers: asked.answers.map((answer) => dropping(facts, answer)),
    actions,
    talk: {
      owner: state.owner,
      about: { number },
      copy: facts.copy,
      sends: !done && !facts.inLine,
    },
  }
}
