import type { ForgeEvent } from "@/lib/core/contracts/forge"

import {
  toComment,
  toIssue,
  type GithubComment,
  type GithubIssue,
} from "../github/events"

/** Forgejo and Gitea write issues and comments much as GitHub does. */

type ForgejoPayload = {
  action?: string
  issue?: GithubIssue
  comment?: GithubComment
  is_pull?: boolean
  repository?: { full_name?: string }
}

const ISSUE_ACTIONS = ["opened", "edited", "reopened", "closed"] as const

export function parseForgejoEvent(
  headers: Headers,
  body: unknown,
): ForgeEvent | null {
  const payload = (body ?? {}) as ForgejoPayload
  const repo = payload.repository?.full_name
  const deliveryId =
    headers.get("x-forgejo-delivery") ?? headers.get("x-gitea-delivery")
  const event = headers.get("x-forgejo-event") ?? headers.get("x-gitea-event")
  if (!repo || !deliveryId || !payload.issue) return null
  const pull = Boolean(payload.is_pull || payload.issue.pull_request)
  if (pull && event !== "issue_comment") return null
  const base = { repo, deliveryId }

  if (event === "issues") {
    const action = ISSUE_ACTIONS.find((name) => name === payload.action)
    if (!action) return null
    return { ...base, type: "issue", action, issue: toIssue(payload.issue) }
  }
  if (event === "issue_comment" && payload.comment) {
    if (payload.action !== "created") return null
    return {
      ...base,
      type: "issue_comment",
      issueNumber: payload.issue.number,
      ...(pull ? { pull } : {}),
      comment: toComment(payload.comment),
    }
  }
  return null
}
