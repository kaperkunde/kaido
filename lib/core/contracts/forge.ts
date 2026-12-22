import type { Result } from "@kaperkunde/next-kit"

/** One forge connection's API. GitHub first; Forgejo implements the same. */

/** "owner/name". */
export type RepoName = string

export type ForgeIssue = {
  number: number
  title: string
  body: string
  state: "open" | "closed"
  url: string
  author: string
  isBot: boolean
  labels: string[]
  createdAt: Date
  updatedAt: Date
}

export type ForgeComment = {
  id: string
  body: string
  author: string
  isBot: boolean
  createdAt: Date
}

export type ForgePullRequest = {
  number: number
  url: string
  state: "open" | "closed"
  merged: boolean
  head: string
  base: string
}

export type ForgeCheckRun = {
  name: string
  state: "pending" | "passed" | "failed"
  url: string | null
}

export type ForgeEvent = { repo: RepoName; deliveryId: string } & (
  | {
      type: "issue"
      action: "opened" | "edited" | "reopened" | "closed"
      issue: ForgeIssue
    }
  | { type: "issue_comment"; issueNumber: number; comment: ForgeComment }
  | { type: "pull_request_closed"; number: number; merged: boolean }
)

export type ForgeRepository = {
  fullName: RepoName
  private: boolean
  archived: boolean
}

export interface ForgeAdapter {
  /** What the sign-in reaches. `truncated` when the list was cut off. */
  listRepositories(): Promise<
    Result<{ repositories: ForgeRepository[]; truncated: boolean }>
  >
  /** `missing` names the permissions the token lacks. */
  verifyAccess(
    repo: RepoName,
  ): Promise<Result<{ defaultBranch: string; missing: string[] }>>
  /** Checked on the raw body, before parsing it. */
  verifyWebhook(headers: Headers, rawBody: string, secret: string): boolean
  /** Null for an event Kaido ignores. */
  parseWebhook(headers: Headers, body: unknown): ForgeEvent | null
  ensureWebhook(
    repo: RepoName,
    url: string,
    secret: string,
  ): Promise<Result<{ externalId: string }>>
  /**
   * Open and closed ones changed since then, or with `state`, every open one.
   * Never pull requests. `truncated` when the list was cut off.
   */
  listIssues(
    repo: RepoName,
    since?: Date,
    state?: "open",
  ): Promise<Result<{ issues: ForgeIssue[]; truncated?: boolean }>>
  createIssue(
    repo: RepoName,
    input: { title: string; body: string; labels?: string[] },
  ): Promise<Result<{ issue: ForgeIssue }>>
  commentOnIssue(
    repo: RepoName,
    number: number,
    body: string,
  ): Promise<Result<{ commentId: string }>>
  closeIssue(repo: RepoName, number: number): Promise<Result>
  getBranch(
    repo: RepoName,
    name: string,
  ): Promise<Result<{ branch: { name: string; sha: string } | null }>>
  compare(
    repo: RepoName,
    base: string,
    head: string,
  ): Promise<Result<{ files: string[]; additions: number; deletions: number }>>
  findPullRequest(
    repo: RepoName,
    headBranch: string,
  ): Promise<Result<{ pullRequest: ForgePullRequest | null }>>
  openPullRequest(
    repo: RepoName,
    input: {
      head: string
      base: string
      title: string
      body: string
      labels?: string[]
    },
  ): Promise<Result<{ pullRequest: ForgePullRequest }>>
  getChecks(
    repo: RepoName,
    ref: string,
  ): Promise<Result<{ state: ForgeCheckRun["state"]; runs: ForgeCheckRun[] }>>
  mergePullRequest(
    repo: RepoName,
    number: number,
  ): Promise<Result<{ sha: string }>>
  addLabels(repo: RepoName, number: number, labels: string[]): Promise<Result>
}
