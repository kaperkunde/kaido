"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"
import { useState } from "react"

import { TARGET } from "@/components/review/target"
import { useRun } from "@/components/review/use-run"
import { cancelPullMergeAction, mergePullAction } from "@/lib/actions/pulls"
import { isOver } from "@/lib/core/pulls/store"
import { MERGE } from "@/lib/strings/pulls"

import type { PullRow } from "./pull-cards"

/** What pressing Merge would do, as far as the list knows. */
function plan(pull: PullRow) {
  const working = pull.fixer && !isOver(pull.fixer.state)
  const fixable = pull.ownBranch && pull.fixing
  const red = pull.checks === "failed" || pull.conflicts === true
  const running =
    pull.checks === "running" ||
    pull.checks === "held" ||
    pull.checks === "unknown" ||
    pull.conflicts === null
  const no = (why: string) => ({ refused: why })
  const yes = (
    asks: string[],
    confirm: string,
    flags: {
      fix?: boolean
      acceptNoChecks?: boolean
      acceptMissing?: string[]
    } = {},
  ) => ({
    refused: null,
    asks,
    confirm,
    fix: flags.fix ?? false,
    acceptNoChecks: flags.acceptNoChecks ?? false,
    acceptMissing: flags.acceptMissing ?? [],
  })
  if (pull.draft) return no(MERGE.draft)
  if (working) {
    return yes([MERGE.ask.working], MERGE.whenGreen, { fix: true })
  }
  if (red) {
    if (!pull.ownBranch) return no(MERGE.fork)
    if (!pull.fixing) return no(MERGE.fixingOff(pull.repo))
    return yes(
      pull.conflicts ? [MERGE.ask.fix, MERGE.ask.conflicts] : [MERGE.ask.fix],
      MERGE.fixAndMerge,
      { fix: true },
    )
  }
  const missing = pull.fixer?.missing ?? []
  if (missing.length > 0) {
    return yes([MERGE.ask.missing(missing.join(", "))], MERGE.mergeWithout, {
      acceptMissing: missing,
      acceptNoChecks: pull.checks === "none",
    })
  }
  if (pull.notStarted.length > 0) {
    return yes(
      [
        MERGE.ask.required(pull.notStarted.join(", ")),
        fixable ? MERGE.ask.waitFix : MERGE.ask.waitStop,
      ],
      MERGE.whenGreen,
      { fix: fixable },
    )
  }
  if (running) {
    // Whether it conflicts may still be open where there are no checks.
    const bare = pull.checks === "none"
    return yes(
      bare
        ? [MERGE.ask.none, ...(fixable ? [MERGE.ask.noneFix] : [])]
        : [
            pull.checks === "held"
              ? MERGE.ask.held
              : pull.checks === "running"
                ? MERGE.ask.wait
                : MERGE.ask.look,
            fixable ? MERGE.ask.waitFix : MERGE.ask.waitStop,
          ],
      bare ? MERGE.confirm : MERGE.whenGreen,
      { fix: fixable, acceptNoChecks: bare },
    )
  }
  if (pull.checks === "none") {
    return yes([MERGE.ask.none], MERGE.confirm, { acceptNoChecks: true })
  }
  return yes([MERGE.ask.green], MERGE.confirm)
}

/** Merge, asked once more in place; or take a waiting merge back. */
export function MergeButton({ pull }: { pull: PullRow }) {
  // As it was when they pressed: the page refreshes itself, and what they
  // confirm must not change under their finger. The server compares the head.
  const [asked, setAsked] = useState<PullRow | null>(null)
  const { pending, error, run } = useRun()
  const fixer = pull.fixer
  const waiting = fixer && fixer.merge && !isOver(fixer.state)

  if (waiting) {
    return (
      <div className="flex flex-col items-start gap-1">
        {fixer.state !== "merging" && (
          <Button
            variant="destructive-soft"
            className={TARGET}
            disabled={pending}
            onClick={() =>
              run(() => cancelPullMergeAction({ runId: fixer.runId }))
            }
          >
            {pending ? MERGE.cancelling : MERGE.cancel}
          </Button>
        )}
        <FormError error={error} />
      </div>
    )
  }

  const seen = asked ?? pull
  const next = plan(seen)
  const merge = () => {
    if (next.refused !== null) return
    setAsked(null)
    run(() =>
      mergePullAction({
        repoId: seen.repoId,
        number: seen.number,
        head: seen.head,
        base: seen.base,
        fix: next.fix,
        acceptNoChecks: next.acceptNoChecks,
        acceptMissing: next.acceptMissing,
      }),
    )
  }

  return (
    <div className="flex flex-col items-start gap-2">
      {!asked && (
        <Button
          className={`${TARGET} self-stretch md:self-start`}
          disabled={pending}
          onClick={() => setAsked(pull)}
        >
          {pending ? MERGE.merging : MERGE.button}
        </Button>
      )}
      {asked && (
        <div
          role="group"
          className="bg-muted flex w-full flex-col gap-2 rounded-lg p-3 text-sm"
        >
          {next.refused !== null ? (
            <p>{next.refused}</p>
          ) : (
            <>
              <p className="font-medium wrap-anywhere">
                {MERGE.ask.target(
                  seen.title,
                  seen.repo,
                  seen.number,
                  seen.base,
                )}
              </p>
              {next.asks.map((line) => (
                <p key={line}>{line}</p>
              ))}
            </>
          )}
          <div className="flex flex-wrap gap-2">
            {next.refused === null && (
              <Button className={TARGET} onClick={merge}>
                {next.confirm}
              </Button>
            )}
            <Button
              variant="outline"
              className={TARGET}
              onClick={() => setAsked(null)}
            >
              {MERGE.close}
            </Button>
          </div>
        </div>
      )}
      <FormError error={error} />
    </div>
  )
}
