import type {
  ForgeComment,
  ForgeEvent,
  ForgeIssue,
} from "@/lib/core/contracts/forge"

/** The shapes of GitHub's issues and comments, in REST answers and webhooks. */

export type GithubUser = { login?: string; type?: string; id?: number } | null

export type GithubIssue = {
  number: number
  title?: string | null
  body?: string | null
  state?: string
  html_url: string
  user?: GithubUser
  author_association?: string
  performed_via_github_app?: { slug?: string; id?: number } | null
  labels?: ({ name?: string } | string)[]
  created_at: string
  updated_at: string
  pull_request?: unknown
}

export type GithubComment = {
  id: number
  body?: string | null
  user?: GithubUser
  author_association?: string
  performed_via_github_app?: { slug?: string; id?: number } | null
  created_at: string
}

const userId = (user: GithubUser | undefined) =>
  typeof user?.id === "number" && Number.isSafeInteger(user.id) && user.id > 0
    ? String(user.id)
    : undefined

/** Who wrote it, beyond the login. */
function writer(from: GithubIssue | GithubComment) {
  const app = from.performed_via_github_app
  return {
    authorId: userId(from.user),
    authorAssociation: from.author_association,
    viaApp: app ? (app.slug ?? String(app.id)) : undefined,
  }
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
    ...writer(issue),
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
    ...writer(comment),
    createdAt: new Date(comment.created_at),
  }
}

export type GithubPayload = {
  action?: string
  issue?: GithubIssue
  comment?: GithubComment
  pull_request?: { number: number; merged?: boolean }
  /** Of a `push` delivery: "refs/heads/main". */
  ref?: string
  /** Of a `status` delivery. */
  state?: string
  branches?: { name?: string }[]
  check_suite?: { head_branch?: string | null }
  check_run?: { check_suite?: { head_branch?: string | null } }
  repository?: { full_name?: string; default_branch?: string }
  installation?: { id?: number }
  repositories_added?: { full_name: string }[]
  repositories_removed?: { full_name: string }[]
  sender?: GithubUser
  changes?: {
    title?: { from?: string | null }
    body?: { from?: string | null }
    old_issue?: unknown
    old_repository?: unknown
  }
}

const ISSUE_ACTIONS = ["opened", "edited", "reopened", "closed"] as const

/** What changes the list of open pull requests or a line in it. */
const PULL_CHANGES = new Set([
  "opened",
  "reopened",
  "synchronize",
  "edited",
  "ready_for_review",
  "converted_to_draft",
  "labeled",
  "unlabeled",
])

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
    const { changes } = payload
    return {
      ...base,
      type: "issue",
      action,
      issue: toIssue(payload.issue),
      delivery: {
        senderId: userId(payload.sender),
        // Either field, whatever it holds, says it came from elsewhere.
        transferred: Boolean(
          changes && ("old_issue" in changes || "old_repository" in changes),
        ),
        ...(changes?.title ? { previousTitle: changes.title.from ?? "" } : {}),
        ...(changes?.body ? { previousBody: changes.body.from ?? "" } : {}),
      },
    }
  }
  if (event === "issue_comment" && payload.issue && payload.comment) {
    if (payload.action !== "created") return null
    return {
      ...base,
      type: "issue_comment",
      issueNumber: payload.issue.number,
      ...(payload.issue.pull_request
        ? { pull: true }
        : { issue: toIssue(payload.issue) }),
      comment: toComment(payload.comment),
    }
  }
  if (event === "pull_request" && payload.pull_request) {
    if (PULL_CHANGES.has(payload.action ?? "")) {
      const { number } = payload.pull_request
      return { ...base, type: "pull_request_changed", number }
    }
    if (payload.action !== "closed") return null
    return {
      ...base,
      type: "pull_request_closed",
      number: payload.pull_request.number,
      merged: Boolean(payload.pull_request.merged),
    }
  }
  // The App is told of the rest only where its owner ticked them.
  if (event === "push") {
    const main = payload.repository?.default_branch
    return main && payload.ref === `refs/heads/${main}`
      ? { ...base, type: "main_pushed" }
      : null
  }
  if (
    ((event === "check_suite" || event === "check_run") &&
      payload.action === "completed") ||
    (event === "status" && payload.state !== "pending")
  ) {
    const suite = payload.check_suite ?? payload.check_run?.check_suite
    const named = [
      suite?.head_branch,
      ...(payload.branches ?? []).map((branch) => branch.name),
    ]
    return {
      ...base,
      type: "checks_finished",
      branches: named.filter((name) => typeof name === "string"),
    }
  }
  return null
}
