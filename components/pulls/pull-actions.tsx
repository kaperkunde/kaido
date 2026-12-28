"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"

import { TARGET } from "@/components/review/target"
import { useRun } from "@/components/review/use-run"
import {
  cancelPullMergeAction,
  closePullAction,
  mergePullAction,
  requestPullOpinionAction,
} from "@/lib/actions/pulls"
import { isOver } from "@/lib/core/pulls/store"
import { CLOSE, HOLD, MERGE, OPINION, PULLS } from "@/lib/strings/pulls"

import type { PullRow } from "./pull-cards"

type Plan = {
  label: string
  /** The fixer may go first, or is at it already. */
  fix?: boolean
  acceptNoChecks?: boolean
  acceptMissing?: string[]
  /** The fixer puts right what the opinion found, before the merge. */
  fixFirst?: boolean
}

const fixLabel = (pull: PullRow) =>
  pull.onGithub ? MERGE.fixOnly : MERGE.fixAndMerge

/**
 * What the button says, which is what it does. A string is why there is none;
 * null where the card says so already.
 */
function plan(pull: PullRow): Plan | string | null {
  if (pull.draft || pull.fixRun?.merges || pull.block) return null
  const working = pull.fixer && !isOver(pull.fixer.state)
  // The fixer may put it right. Its merge is a person's, on GitHub.
  if (pull.onGithub && (working || pull.fixRun?.working)) return null
  if (working || pull.fixRun?.working) {
    return { label: MERGE.whenGreen, fix: true }
  }
  if (pull.checks === "failed" || pull.conflicts) {
    if (!pull.ownBranch) return MERGE.fork
    if (!pull.fixing) return MERGE.fixingOff(pull.repo)
    return { label: fixLabel(pull), fix: true }
  }
  const bare = pull.checks === "none"
  const missing = pull.fixer?.missing ?? []
  if (missing.length > 0) {
    return {
      label: MERGE.mergeWithout,
      acceptMissing: missing,
      acceptNoChecks: bare,
    }
  }
  if (
    pull.notStarted.length > 0 ||
    pull.checks === "running" ||
    pull.checks === "held" ||
    pull.checks === "cancelled" ||
    pull.checks === "unknown" ||
    (pull.conflicts === null && !bare)
  ) {
    return { label: MERGE.whenGreen, fix: true }
  }
  return bare
    ? { label: MERGE.noChecks, acceptNoChecks: true }
    : { label: MERGE.button }
}

/** The one with the fixer, where the opinion found something in the code. */
function fixPlan(pull: PullRow): Plan | string {
  if (!pull.ownBranch) return MERGE.fork
  if (!pull.fixing) return MERGE.fixingOff(pull.repo)
  return { label: fixLabel(pull), fix: true, fixFirst: true }
}

type Choice = { label: string; run: () => void }

/**
 * What a person can do with it. What Kaido recommends is the main button, all
 * else stands beside it, and asks once where it goes against that. Where the
 * card asks something, the main button is the answer to it, or there is none.
 * Without a question or an opinion the merge is the main button.
 */
export function PullActions({ pull }: { pull: PullRow }) {
  const { pending, error, run } = useRun()
  const { fixer, opinion, hold, toFix } = pull
  const waiting = fixer && fixer.merge && !isOver(fixer.state)

  const merge = (
    {
      fix = false,
      acceptNoChecks = false,
      acceptMissing = [],
      fixFirst = false,
    }: Plan,
    // The server compares what they saw with what is there.
    { repoId, number, head, base } = pull,
  ) => {
    // What they agree to is this reason, so the server gets it back.
    const told = hold ?? (fixFirst ? null : toFix)
    const against =
      told ?? (opinion?.verdict === "close" ? opinion.summary : null)
    if (against && !window.confirm(OPINION.ask(against, OPINION.mergeAnyway))) {
      return
    }
    run(() =>
      mergePullAction({
        repoId,
        number,
        head,
        base,
        fix,
        fixFirst,
        acceptNoChecks,
        acceptMissing,
        acceptHold: told ?? undefined,
      }),
    )
  }

  if (waiting) {
    // ./block-card has its buttons.
    if (fixer.state === "merging" || pull.block) return null
    // While something else is asked, going on is not the answer.
    const variant =
      pull.ask?.recommended.action === "hold" ? "outline" : undefined
    return (
      <div className="flex flex-col items-start gap-2">
        <div className="flex flex-wrap gap-2">
          {fixer.stuck && (
            <Button
              variant={variant}
              className={TARGET}
              disabled={pending}
              onClick={() => merge({ label: MERGE.retry, fix: true })}
            >
              {MERGE.retry}
            </Button>
          )}
          {fixer.asks && !fixer.stuck && (
            <Button
              variant={variant}
              className={TARGET}
              disabled={pending}
              onClick={() => merge({ label: MERGE.whenGreen, fix: true })}
            >
              {MERGE.whenGreen}
            </Button>
          )}
          <Button
            variant="destructive-soft"
            className={TARGET}
            disabled={pending}
            onClick={() =>
              run(() => cancelPullMergeAction({ runId: fixer.runId }))
            }
          >
            {MERGE.cancel}
          </Button>
        </div>
        <FormError error={error} />
      </div>
    )
  }

  const { repoId, number, head } = pull
  const verdict = opinion?.verdict ?? (hold ? "step" : null)
  const working = Boolean(fixer && !isOver(fixer.state))
  const plain = pull.dropped ? null : plan(pull)
  // A fixer at work on it is not asked for a second time.
  const fixes = toFix && !working ? fixPlan(pull) : null
  const why = [fixes, plain].find((one) => typeof one === "string")

  const asChoice = (one: Plan | string | null, label?: string) =>
    one && typeof one !== "string"
      ? { label: label ?? one.label, run: () => merge(one) }
      : null
  const anyway =
    verdict === "step" ||
    (verdict === "close" &&
      typeof plain !== "string" &&
      plain?.label === MERGE.button)
  const merges = asChoice(plain, anyway ? HOLD.anyway : undefined)
  // A fix run that has its branch is not taken from it.
  const closes: Choice | null = pull.fixRun?.working
    ? null
    : {
        label: CLOSE.button,
        run: () => {
          const against =
            verdict && verdict !== "close" ? (opinion?.summary ?? hold) : null
          if (
            against &&
            !window.confirm(OPINION.ask(against, OPINION.closeAnyway))
          ) {
            return
          }
          run(() =>
            closePullAction({ repoId, number, head, anyway: against !== null }),
          )
        },
      }
  const again: Choice | null =
    opinion &&
    !opinion.byRule &&
    (opinion.state === "made" || opinion.state === "failed")
      ? {
          label: OPINION.again,
          run: () => run(() => requestPullOpinionAction({ repoId, number })),
        }
      : null

  const looks = opinion?.state === "looking" || opinion?.state === "paused"
  // The card asks for one of these: that one is the button.
  const wanted = {
    merge: merges,
    fix:
      asChoice(fixes) ??
      (plain && typeof plain !== "string" && plain.fix ? merges : null),
    close_pull_request: closes,
  }
  const { ask } = pull
  const action = ask?.recommended.action
  // To "hold" no button here is the answer: the card says where to give it.
  const answer =
    action === "merge" || action === "fix" || action === "close_pull_request"
      ? wanted[action]
      : null
  const main = ask
    ? answer
    : verdict === "close"
      ? closes
      : verdict === "step" || looks
        ? null
        : fixes
          ? asChoice(fixes)
          : (merges ?? (pull.close !== null ? closes : null))
  // Without an opinion, closing is only offered where the fixer said so or main
  // has it already.
  const others = [
    asChoice(fixes),
    merges,
    ask || opinion || hold || pull.close !== null || pull.inMain
      ? closes
      : null,
    again,
  ]
    .filter((one) => one !== null)
    .filter(
      ({ label }, index, all) =>
        label !== main?.label &&
        all.findIndex((one) => one.label === label) === index,
    )

  if (!main && others.length === 0 && !why) return null
  return (
    <div className="flex flex-col items-start gap-2">
      {plain && typeof plain !== "string" && plain.acceptMissing && (
        <p className="text-sm wrap-anywhere">
          <bdi>{MERGE.neverRan(plain.acceptMissing)}</bdi>
        </p>
      )}
      {why && verdict !== "close" && (
        <p className="text-muted-foreground text-sm">{why as string}</p>
      )}
      <div className="flex flex-wrap items-start gap-2 self-stretch">
        {main && (
          <Button className={TARGET} disabled={pending} onClick={main.run}>
            {pending ? PULLS.working : main.label}
          </Button>
        )}
        {others.map((one) => (
          <Button
            key={one.label}
            variant="outline"
            className={TARGET}
            disabled={pending}
            onClick={one.run}
          >
            {one.label}
          </Button>
        ))}
      </div>
      <FormError error={error} />
    </div>
  )
}
