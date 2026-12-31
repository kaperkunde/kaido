import { firstSentences, summaryProblem } from "@/lib/core/cards/words"
import { why, type WhyYou } from "@/lib/core/contracts/why-you"
import type { AskAction } from "@/lib/core/contracts/ask"
import type { State } from "@/lib/core/state/types"
import { paths } from "@/lib/core/urls"
import type { FixRun, PullRun, Repo } from "@/lib/generated/prisma/client"
import { SETUP, WORKFLOW_JUDGE } from "@/lib/strings/fix"
import { CLOSE, PULL_RULE, PULL_RUN } from "@/lib/strings/pulls"
import { UI } from "@/lib/strings/review"
import { WHY_ISSUE, WHY_PULL } from "@/lib/strings/why-you"

import { isCi, type blockOf, type stuckOf } from "./block"

/**
 * Why a person is asked about a pull request and Kaido does not go on by
 * itself. What it changes and how its checks went is no reason: the card has
 * that already. Settings, what a run ended with and who opened it are.
 */

type Block = NonNullable<ReturnType<typeof blockOf>>
type Stuck = NonNullable<ReturnType<typeof stuckOf>>

type Fix = Pick<
  FixRun,
  "state" | "strategy" | "deliveryByRules" | "outcome" | "protectedFiles"
>

export type WhyFacts = {
  repo: Pick<
    Repo,
    | "id"
    | "strategy"
    | "targetBranch"
    | "rulesChooseDelivery"
    | "fixingEnabled"
    | "mergeWorkflows"
    | "judgeWorkflows"
  >
  /** The organization's `pullCare`, and with it `pullJudge`. */
  care: boolean
  judges: boolean
  github: boolean
  at: State
  /** What the main button does. */
  action: AskAction | null
  block: Block | null
  stuck: Stuck | null
  blockedOn: string | null
  /** The fix run it came from. */
  fix: Fix | null
  /** What was changed that a person looks at first. */
  touched: Pick<PullRun, "protectedFiles" | "protectedWhy"> | null
  /** A session that stopped at this commit left a question. */
  asked: boolean
  step: boolean
  red: boolean
  ownBranch: boolean
  shared: boolean
  dropped: boolean
  /** The fixer says to close it, and why Kaido did not. */
  close: { left: string | null } | null
  /** Left to a person by the team's rule or by the facts. */
  left: string | null
  /** The fixer takes it up no more by itself. */
  tried: boolean
  dayOver: boolean
}

/** Kaido's own words on why it does not close one that the fixer is sure of. */
const LEFT: string[] = [
  CLOSE.outside,
  CLOSE.kept,
  CLOSE.reopened,
  CLOSE.pressed,
  PULL_RUN.fork,
]

const setup = (repo: WhyFacts["repo"]) => paths.fixSetup(repo.id)

export function whyPull(pull: WhyFacts): WhyYou {
  const { repo, at, action, fix } = pull
  if (at.reason === "permission") return why(WHY_ISSUE.permission)
  if (at.reason === "signed_out") return why(WHY_ISSUE.signedOut)
  if (at.reason === "session") return why(WHY_ISSUE.session)
  if (fix?.state === "paused") return why(WHY_ISSUE.fixer)
  if (!pull.github) return why(WHY_PULL.forge)
  // Else the block is only in the way of a merge that is not asked for.
  if (pull.block && action === null) return whyBlocked(pull.block, repo)
  if (pull.stuck) return why(whyStuck(pull.stuck, pull.blockedOn ?? ""))
  if (pull.step && action === "hold") return why(WHY_PULL.step)
  if (action === "close_pull_request") return whyClose(pull)

  if (action === "merge" && fix && leavesMerges(pull)) {
    return why(
      repo.rulesChooseDelivery && repo.targetBranch
        ? WHY_PULL.repoOrRules
        : WHY_PULL.repo,
      SETUP.strategy,
      setup(repo),
    )
  }
  if (pull.asked) return why(WHY_PULL.fixer)
  if (action === "merge" && pull.touched) {
    return whyProtected(pull.touched, repo)
  }
  // Why Kaido gave its own fix to a person.
  if (fix?.state === "pr_for_human" && !fix.protectedFiles.length) {
    const outcome = firstSentences(fix.outcome ?? "", 1)
    if (outcome) return why(outcome)
  }
  if (pull.red) return whyRed(pull)
  if (action === "fix") return why(WHY_PULL.opinionFix)
  if (fix) {
    if (fix.strategy !== "merge_dev") {
      return fix.deliveryByRules
        ? why(WHY_PULL.rules, UI.rules, paths.rules())
        : why(WHY_PULL.asPull)
    }
    return why(WHY_PULL.runOver)
  }
  return whyNotJudged(pull)
}

const leavesMerges = ({ repo, fix }: WhyFacts) =>
  repo.strategy !== "merge_dev" && fix?.strategy !== "merge_dev"

function whyBlocked(block: Block, repo: WhyFacts["repo"]): WhyYou {
  switch (block.code) {
    case "permission":
      return why(WHY_PULL.permission)
    case "switched_off":
      return why(
        WHY_PULL.onGithub,
        SETUP.mergeWorkflows,
        paths.workflowSwitch(repo.id),
      )
    case "forge_rule":
      return why(WHY_PULL.rule)
    default:
      return why(WHY_PULL.refused)
  }
}

/** `said` can go on in the fixer's words or with names of checks. */
function whyStuck({ code }: Stuck, said: string): string {
  if (code === "late") return WHY_PULL.late
  const starts = (words: (part: string) => string) => said.startsWith(words(""))
  if (starts(PULL_RUN.sameTwice)) return WHY_PULL.sameTwice
  if (starts(PULL_RUN.tooOften)) return WHY_PULL.tooOften
  if (starts(PULL_RUN.refusedOften)) return WHY_PULL.refusedOften
  return WHY_PULL.stuck
}

function whyClose({ dropped, close, left }: WhyFacts): WhyYou {
  if (dropped) return why(WHY_PULL.dropped)
  if (!close) return left ? why(leftWords(left)) : why(WHY_PULL.opinionClose)
  return why(
    close.left && LEFT.includes(close.left) ? close.left : WHY_PULL.notSure,
  )
}

function whyProtected(
  { protectedFiles, protectedWhy }: NonNullable<WhyFacts["touched"]>,
  repo: WhyFacts["repo"],
): WhyYou {
  const said = protectedWhy ?? ""
  if (said.includes(PULL_RUN.beyondConflicts)) return why(WHY_PULL.beyond)
  // What it changes in a workflow, or in what one runs.
  const mark = WORKFLOW_JUDGE.asks("")
  const at = said.lastIndexOf(mark)
  const found = at === -1 ? "" : firstSentences(said.slice(at + mark.length), 1)
  if (found) return why(found[0]!.toUpperCase() + found.slice(1))
  return protectedFiles.every(isCi) &&
    repo.mergeWorkflows &&
    !repo.judgeWorkflows
    ? why(WHY_PULL.workflows, SETUP.judgeWorkflows, setup(repo))
    : why(WHY_PULL.protected, SETUP.paths, setup(repo))
}

/** Its checks fail or it has conflicts, and no fixer is at it. */
function whyRed(pull: WhyFacts): WhyYou {
  const off = whyOff(pull)
  if (!pull.ownBranch) return why(WHY_PULL.fork)
  if (off) return off
  if (pull.shared) return why(WHY_PULL.shared)
  if (pull.tried) return why(WHY_PULL.tried)
  return pull.dayOver
    ? why(WHY_PULL.dayOver, PULL_RULE.scheduledLimit, paths.settings("fixer"))
    : why(WHY_PULL.schedule)
}

function whyOff({ repo, care }: WhyFacts): WhyYou | null {
  if (!repo.fixingEnabled) {
    return why(WHY_PULL.fixingOff, SETUP.on, setup(repo))
  }
  return care
    ? null
    : why(WHY_PULL.careOff, PULL_RULE.on, paths.settings("fixer"))
}

/** Nothing is wrong with it, and it is no fix of Kaido's. */
function whyNotJudged(pull: WhyFacts): WhyYou {
  const off = whyOff(pull)
  if (off) return off
  if (!pull.judges) {
    return why(WHY_PULL.mayNotMerge, PULL_RULE.judge, paths.settings("fixer"))
  }
  return why(pull.left ? leftWords(pull.left) : WHY_PULL.notJudged)
}

/** A session's words where they fit on a card. Untrusted. */
function leftWords(left: string): string {
  const words = firstSentences(left, 1)
  return words && !summaryProblem(words) ? words : WHY_PULL.fixer
}
