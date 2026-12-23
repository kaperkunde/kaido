"use client"

import { Button, buttonVariants } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@kaperkunde/ui/menu"

import { TARGET } from "@/components/review/target"
import { useRun } from "@/components/review/use-run"
import { cancelPullMergeAction, mergePullAction } from "@/lib/actions/pulls"
import { isOver } from "@/lib/core/pulls/store"
import { HOLD, MERGE, PULLS } from "@/lib/strings/pulls"

import { CloseButton } from "./close-button"
import type { PullRow } from "./pull-cards"

type Plan = {
  label: string
  /** The fixer may go first, or is at it already. */
  fix?: boolean
  acceptNoChecks?: boolean
  acceptMissing?: string[]
}

/**
 * What the button says, which is what it does. A string is why there is none;
 * null where the card says so already.
 */
function plan(pull: PullRow): Plan | string | null {
  if (pull.draft || pull.fixRun?.merges) return null
  const working = pull.fixer && !isOver(pull.fixer.state)
  if (working || pull.fixRun?.working) {
    return { label: MERGE.whenGreen, fix: true }
  }
  if (pull.checks === "failed" || pull.conflicts) {
    if (!pull.ownBranch) return MERGE.fork
    if (!pull.fixing) return MERGE.fixingOff(pull.repo)
    return { label: MERGE.fixAndMerge, fix: true }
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
    pull.checks === "unknown" ||
    (pull.conflicts === null && !bare)
  ) {
    return { label: MERGE.whenGreen, fix: true }
  }
  return bare
    ? { label: MERGE.noChecks, acceptNoChecks: true }
    : { label: MERGE.button }
}

/** Merges at one press, or takes a merge that waits back. */
export function MergeButton({
  pull,
  quiet = false,
}: {
  pull: PullRow
  /** Another button is the one to press. */
  quiet?: boolean
}) {
  const { pending, error, run } = useRun()
  const fixer = pull.fixer
  const waiting = fixer && fixer.merge && !isOver(fixer.state)

  const merge = (
    { fix = false, acceptNoChecks = false, acceptMissing = [] }: Plan,
    // The server compares what they saw with what is there.
    { repoId, number, head, base, hold } = pull,
  ) => {
    // What they agree to is this reason, so the server gets it back.
    if (hold && !window.confirm(HOLD.ask(hold))) return
    run(() =>
      mergePullAction({
        repoId,
        number,
        head,
        base,
        fix,
        acceptNoChecks,
        acceptMissing,
        acceptHold: hold ?? undefined,
      }),
    )
  }

  if (waiting) {
    if (fixer.state === "merging") return null
    return (
      <div className="flex flex-col items-start gap-2">
        <div className="flex flex-wrap gap-2">
          {fixer.stuck && (
            <Button
              className={TARGET}
              disabled={pending}
              onClick={() => merge({ label: MERGE.retry, fix: true })}
            >
              {MERGE.retry}
            </Button>
          )}
          {fixer.asks && !fixer.stuck && (
            <Button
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

  const next = pull.dropped ? null : plan(pull)
  if (pull.hold) {
    return (
      <div className="flex flex-col items-start gap-2">
        <div className="flex flex-wrap items-start gap-2 self-stretch">
          {/* A fix run that has its branch is not taken from it. */}
          {!pull.fixRun?.working && <CloseButton pull={pull} />}
          {next && typeof next !== "string" && (
            <Menu>
              <MenuTrigger
                className={`${buttonVariants({ variant: "outline" })} ${TARGET}`}
                disabled={pending}
              >
                {pending ? MERGE.merging : PULLS.more}
              </MenuTrigger>
              <MenuContent align="end">
                <MenuItem
                  className="min-h-11 md:min-h-8"
                  onClick={() => merge(next)}
                >
                  {HOLD.anyway}
                </MenuItem>
              </MenuContent>
            </Menu>
          )}
        </div>
        <FormError error={error} />
      </div>
    )
  }
  if (next === null) return null
  if (typeof next === "string") {
    return <p className="text-muted-foreground text-sm">{next}</p>
  }
  return (
    <div className="flex flex-col items-start gap-2">
      {next.acceptMissing && (
        <p className="text-sm wrap-anywhere">
          <bdi>{MERGE.neverRan(next.acceptMissing)}</bdi>
        </p>
      )}
      <Button
        variant={quiet ? "outline" : "default"}
        className={`${TARGET} self-stretch md:self-start`}
        disabled={pending}
        onClick={() => merge(next)}
      >
        {pending ? MERGE.merging : next.label}
      </Button>
      <FormError error={error} />
    </div>
  )
}
