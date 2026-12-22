import type {
  ForgeComment,
  ForgeEvent,
  ForgeIssue,
} from "@/lib/core/contracts/forge"

/** The shapes of GitHub's issues and comments, in REST answers and webhooks. */

export type GithubUser = { login?: string; type?: string } | null

export type GithubIssue = {
  number: number
  title?: string | null
  body?: string | null
  state?: string
  html_url: string
  user?: GithubUser
  labels?: ({ name?: string } | string)[]
  created_at: string
  updated_at: string
  pull_request?: unknown
}

export type GithubComment = {
  id: number
  body?: string | null
  user?: GithubUser
  created_at: string
}

const author = (user: GithubUser | undefined) => ({
  author: user?.login ?? "ghost",
  isBot: user?.type === "Bot" || Boolean(user?.login?.endsWith("[bot]")),
})

export function toIssue(issue: GithubIssue): ForgeIssue {
  return {
    number: issue.number,
    title: issue.title ?? "",
    body: issue.body ?? "",
    state: issue.state === "closed" ? "closed" : "open",
    url: issue.html_url,
    ...author(issue.user),
    labels: (issue.labels ?? []).map((label) =>
      typeof label === "string" ? label : (label.name ?? ""),
    ),
    createdAt: new Date(issue.created_at),
    updatedAt: new Date(issue.updated_at),
  }
}

export function toComment(comment: GithubComment): ForgeComment {
  return {
    id: String(comment.id),
    body: comment.body ?? "",
    ...author(comment.user),
    createdAt: new Date(comment.created_at),
  }
}

export type GithubPayload = {
  action?: string
  issue?: GithubIssue
  comment?: GithubComment
  pull_request?: { number: number; merged?: boolean }
  repository?: { full_name?: string }
  installation?: { id?: number }
  repositories_added?: { full_name: string }[]
  repositories_removed?: { full_name: string }[]
}

const ISSUE_ACTIONS = ["opened", "edited", "reopened", "closed"] as const

export function parseGithubEvent(
  headers: Headers,
  body: unknown,
): ForgeEvent | null {
  const payload = (body ?? {}) as GithubPayload
  const repo = payload.repository?.full_name
  const deliveryId = headers.get("x-github-delivery")
  if (!repo || !deliveryId) return null
  const base = { repo, deliveryId }
  const event = headers.get("x-github-event")

  if (event === "issues" && payload.issue) {
    const action = ISSUE_ACTIONS.find((name) => name === payload.action)
    if (!action || payload.issue.pull_request) return null
    return { ...base, type: "issue", action, issue: toIssue(payload.issue) }
  }
  if (event === "issue_comment" && payload.issue && payload.comment) {
    if (payload.action !== "created" || payload.issue.pull_request) return null
    return {
      ...base,
      type: "issue_comment",
      issueNumber: payload.issue.number,
      comment: toComment(payload.comment),
    }
  }
  if (event === "pull_request" && payload.pull_request) {
    if (payload.action !== "closed") return null
    return {
      ...base,
      type: "pull_request_closed",
      number: payload.pull_request.number,
      merged: Boolean(payload.pull_request.merged),
    }
  }
  return null
}
