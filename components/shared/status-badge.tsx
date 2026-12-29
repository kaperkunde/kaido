import type {
  FixState,
  FixStep,
  IssueStatus,
} from "@/lib/generated/prisma/enums"

import type { QuestionState } from "@/lib/core/fix/question"
import { FINDING } from "@/lib/strings/findings"
import {
  ABANDON,
  LIMIT,
  MACHINE,
  OUTSIDE,
  WAIT,
  WAIT_PULL,
} from "@/lib/strings/fix"
import { PCP } from "@/lib/strings/pcp"

import { Pill, type Tone } from "./pill"

const ISSUE: Record<IssueStatus, [string, Tone]> = {
  new: ["New", "primary"],
  open: ["Open", "neutral"],
  waiting_review: ["Waiting for you", "warning"],
  waiting_reporter: ["Waiting for reporter", "warning"],
  fix_running: ["Fix running", "primary"],
  closed: ["Closed", "success"],
}

/** An issue's status. A maybe-duplicate says so instead. */
export function StatusBadge({
  status,
  maybeDuplicateOf,
}: {
  status: IssueStatus
  /** The other issue's number. */
  maybeDuplicateOf?: number | null
}) {
  if (maybeDuplicateOf && status !== "closed") {
    return <Pill tone="warning">Possible duplicate of #{maybeDuplicateOf}</Pill>
  }
  const [label, tone] = ISSUE[status]
  return <Pill tone={tone}>{label}</Pill>
}

const FIX: Record<FixState, [string, Tone]> = {
  queued: ["Queued", "neutral"],
  starting: ["Starting", "primary"],
  session_running: ["Fixing", "primary"],
  blocked: ["Needs you", "warning"],
  branch_pushed: ["Branch pushed", "primary"],
  pr_open: ["Pull request opened", "primary"],
  waiting_ci: ["Checks running", "warning"],
  merged: ["Merged", "success"],
  pr_for_human: ["Pull request for you", "warning"],
  branch_only: ["Branch pushed", "success"],
  failed: ["Failed", "danger"],
  cancelled: ["Cancelled", "neutral"],
  abandoned: ["Ended without a change", "neutral"],
  paused: ["Paused", "warning"],
  reproduced: ["Reproduced", "success"],
  not_reproduced: ["Not reproduced", "warning"],
  waiting_outside: [OUTSIDE.title, "neutral"],
  passed: ["Passes again", "success"],
}

export function FixStateBadge({
  state,
  step,
  question,
  outOfUsage,
  waitingFor,
  waitingForIssue,
  waitingForPull,
  waitingForTools,
  waitsForMachine,
  waitsForTurn,
  waitsForPermission,
}: {
  state: FixState
  step?: FixStep
  /** What has become of what it asked a person. */
  question?: QuestionState | null
  /** Its session waits until Claude has usage again. */
  outOfUsage?: boolean
  /** It goes on by itself after another fix. */
  waitingFor?: { issueNumber: number } | null
  /** Or after an issue it filed. */
  waitingForIssue?: { number: number; organization: string | null } | null
  /** Or after a pull request that is there already. */
  waitingForPull?: { number: number } | null
  /** Or once a person has answered about a tool it asked for. */
  waitingForTools?: object | null
  /** Or once a machine is free to run its checks. */
  waitsForMachine?: object | null
  /** Or after another whose checks came in late. */
  waitsForTurn?: boolean
  /** Or once a person has given the App a permission. */
  waitsForPermission?: boolean
}) {
  if (waitingForIssue) {
    return <Pill>{FINDING.chipWaiting(waitingForIssue)}</Pill>
  }
  if (waitingForPull)
    return <Pill>{WAIT_PULL.chip(waitingForPull.number)}</Pill>
  if (waitingForTools) return <Pill tone="warning">{PCP.chip}</Pill>
  if (waitingFor) return <Pill>{WAIT.chip(waitingFor.issueNumber)}</Pill>
  if (waitsForMachine) return <Pill>{MACHINE.chip}</Pill>
  if (waitsForPermission) {
    return <Pill tone="warning">{MACHINE.permissionChip}</Pill>
  }
  if (waitsForTurn) return <Pill>{MACHINE.turnChip}</Pill>
  if (outOfUsage) return <Pill>{LIMIT.chip}</Pill>
  const [label, tone] =
    step === "reproduce" && state === "session_running"
      ? (["Reproducing", "primary"] as const)
      : question && (state === "paused" || state === "abandoned")
        ? ([
            ABANDON.question[question],
            question === "waiting" ? "warning" : "neutral",
          ] as const)
        : FIX[state]
  return <Pill tone={tone}>{label}</Pill>
}
