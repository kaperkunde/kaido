import { ok, type Result } from "@kaperkunde/next-kit"

import type { ForgeOpenPullRequest, RepoName } from "@/lib/core/contracts/forge"

import { looksLikeBot, onlyHeld } from "../bots"
import { forgeRequest, type ForgeClient } from "../http"

/** The open pull requests of a Forgejo or Gitea repository. */

const PAGE = 50
const MAX_PAGES = 10
/** Each head's status is a request of its own: a slow server gets this long. */
const CHECKS_MS = 30_000

type Branch = { ref?: string; sha?: string; repo_id?: number }

type Pull = {
  number: number
  title?: string
  body?: string | null
  user?: { login?: string } | null
  created_at: string
  draft?: boolean
  mergeable?: boolean
  base?: Branch
  head?: Branch
  labels?: { name?: string }[] | null
}

const WIP = /^\s*(\[wip\]|wip:|draft:)/i

const CHECKS: Record<string, ForgeOpenPullRequest["checks"]> = {
  success: "passed",
  warning: "passed",
  failure: "failed",
  error: "failed",
  pending: "running",
}

type Checks = Pick<ForgeOpenPullRequest, "checks" | "pending" | "failed">

async function checksOf(
  client: ForgeClient,
  repo: RepoName,
  sha: string | undefined,
): Promise<Checks> {
  if (!sha) return { checks: "unknown" }
  const result = await forgeRequest<{
    state?: string
    total_count?: number
    statuses?: { context?: string; status?: string }[] | null
  }>(client, "GET", `/repos/${repo}/commits/${encodeURIComponent(sha)}/status`)
  if (!result.ok) return { checks: "unknown" }
  const { state, total_count, statuses } = result.data
  if (!total_count) return { checks: "none" }
  const named = (of: ForgeOpenPullRequest["checks"]) => [
    ...new Set(
      (statuses ?? []).flatMap((row) =>
        row.context && CHECKS[row.status ?? ""] === of ? [row.context] : [],
      ),
    ),
  ]
  const checks = CHECKS[state ?? ""] ?? "unknown"
  const pending = named("running")
  const whole = statuses?.length === total_count
  return {
    checks:
      checks === "running" && whole && onlyHeld(pending) ? "held" : checks,
    pending,
    failed: named("failed"),
  }
}

/** `repo` has been checked to be an "owner/name". */
export async function listForgejoPulls(
  client: ForgeClient,
  repo: RepoName,
): Promise<
  Result<{
    pullRequests: ForgeOpenPullRequest[]
    truncated: boolean
    defaultBranch: string | null
  }>
> {
  const rows: Pull[] = []
  let truncated = true
  for (let page = 1; truncated && page <= MAX_PAGES; page++) {
    const result = await forgeRequest<Pull[]>(
      client,
      "GET",
      `/repos/${repo}/pulls?state=open&limit=${PAGE}&page=${page}`,
    )
    if (!result.ok) return result
    rows.push(...result.data)
    // A server may cap the page below what was asked: read until empty.
    truncated = result.data.length > 0
  }
  const deadline = Date.now() + CHECKS_MS
  const pullRequests: ForgeOpenPullRequest[] = []
  for (const row of rows) {
    const author = row.user?.login ?? "ghost"
    const title = row.title ?? ""
    const draft = row.draft ?? WIP.test(title)
    pullRequests.push({
      number: row.number,
      title,
      author,
      isBot: looksLikeBot(author),
      draft,
      ...(draft ? { body: row.body ?? "" } : {}),
      base: row.base?.ref ?? "",
      head: row.head?.ref ?? "",
      ownBranch: row.head?.repo_id === row.base?.repo_id,
      headSha: row.head?.sha ?? "",
      // Forgejo repositories are not fixed or merged from here.
      headByPerson: false,
      labels: (row.labels ?? []).map((label) => label.name ?? ""),
      ...(Date.now() < deadline
        ? await checksOf(client, repo, row.head?.sha)
        : { checks: "unknown" as const }),
      // A draft is never "mergeable" there, conflicting or not.
      conflicts:
        draft || row.mergeable === undefined ? null : row.mergeable === false,
      createdAt: new Date(row.created_at),
    })
  }
  return ok({ pullRequests, truncated, defaultBranch: null })
}
