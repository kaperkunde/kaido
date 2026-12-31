"use client"

import type { ActionState } from "@kaperkunde/next-kit"
import { useRouter } from "next/navigation"
import { useState, useTransition } from "react"

import { allowAccessAction, declineAccessAction } from "@/lib/actions/access"
import {
  fixPullRequestAction,
  holdPullRequestAction,
  moveIssueAction,
  resumeIssueAction,
  resumePullRequestAction,
} from "@/lib/actions/chat"
import {
  fileFixerFindingAction,
  goOnWithoutPermissionAction,
  retryFixRunAction,
  setFixerPauseAction,
  stopFixRunAction,
} from "@/lib/actions/fix"
import { checkWorkflowPermissionAction } from "@/lib/actions/forge"
import { approveToolCallAction, declineToolCallAction } from "@/lib/actions/pcp"
import {
  closePullAction,
  mergePullAction,
  requestPullOpinionAction,
  stopPullRunAction,
} from "@/lib/actions/pulls"
import {
  approveReviewAction,
  commentToFixerAction,
  reopenIssueAction,
  reviewIssueAction,
  setIssueAppAction,
  setVerdictAction,
} from "@/lib/actions/review"
import { callOf } from "@/lib/core/cards/call"
import type { Act } from "@/lib/core/cards/types"
import { QUEUE } from "@/lib/strings/review"

// Each takes what `callOf` made for it: `call.test.ts` holds them together.
type Send = (input: never) => Promise<ActionState<object>>

/** The registry's actions that a card presses, by name. */
const SENDS: Record<string, Send> = {
  file_fixer_finding: fileFixerFindingAction,
  approve_review: approveReviewAction,
  set_verdict: setVerdictAction,
  add_fixer_comment: commentToFixerAction,
  review_issue: reviewIssueAction,
  reopen_issue: reopenIssueAction,
  resume_issue: resumeIssueAction,
  set_issue_app: setIssueAppAction,
  move_issue: moveIssueAction,
  go_on_without_permission: goOnWithoutPermissionAction,
  retry_fix_run: retryFixRunAction,
  stop_fix_run: stopFixRunAction,
  stop_pull_run: stopPullRunAction,
  decline_tool_call: declineToolCallAction,
  decline_access: declineAccessAction,
  merge_pull_request: mergePullAction,
  request_pull_opinion: requestPullOpinionAction,
  close_pull_request: closePullAction,
  fix_pull_request: fixPullRequestAction,
  hold_pull_request: holdPullRequestAction,
  resume_pull_request: resumePullRequestAction,
  set_fixer_pause: setFixerPauseAction,
}

function send(act: Act): Promise<ActionState<object>> {
  if (act.do === "tool") {
    return approveToolCallAction({ callId: act.callId, always: act.always })
  }
  if (act.do === "access") return allowAccessAction({ ids: act.ids })
  if (act.do === "recheck") {
    return checkWorkflowPermissionAction({ repositoryId: act.repoId })
  }
  const call = callOf(act)
  const by = call && SENDS[call.action]
  if (!by) throw new Error(`Nothing does ${act.do}`)
  return by(call.input as never)
}

export function usePress() {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [error, setError] = useState<string | null>(null)

  const press = (act: Act, done?: () => void) =>
    start(async () => {
      const state = await send(act)
      if (state.status === "error") return setError(state.error)
      const old = "changed" in state && Boolean(state.changed)
      setError(old ? QUEUE.changed : null)
      if (!old) done?.()
      router.refresh()
    })

  return { pending, error, press }
}
