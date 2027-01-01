import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { ForgeAdapter, RepoName } from "@/lib/core/contracts/forge"
import { safeEqual, verifyBody } from "@/lib/core/security/hmac"
import { forgeErrors } from "@/lib/strings/forge"

import { forgeRequest, type ForgeClient } from "../http"
import { marked } from "../marker"
import { parseRepoName } from "../repo-name"
import { toIssue, type GithubComment, type GithubIssue } from "../github/events"
import { parseForgejoEvent } from "./events"
import { listForgejoPulls } from "./pulls"

/** Forgejo and Gitea: issues, comments and webhooks. No fixing. */

const PAGE = 50
const MAX_PAGES = 40

export function forgejoClient(baseUrl: string, token: string): ForgeClient {
  return {
    name: "Forgejo",
    base: `${baseUrl.replace(/\/+$/, "")}/api/v1`,
    userGiven: true,
    authorization: async () => ok({ value: `token ${token}` }),
  }
}

const unavailable = async () => fail("UNAVAILABLE", forgeErrors.noFixing)

export function forgejoAdapter(client: ForgeClient): ForgeAdapter {
  async function call<T>(
    method: string,
    repo: RepoName,
    rest: string,
    body?: unknown,
  ) {
    const name = parseRepoName(repo)
    if (!name) return fail("INVALID", "That is not a repository name.")
    return forgeRequest<T>(client, method, `/repos/${name}${rest}`, body)
  }

  return {
    async listRepositories() {
      type Row = {
        full_name: string
        private: boolean
        archived?: boolean
        description?: string | null
      }
      const rows: Row[] = []
      let truncated = true
      for (let page = 1; truncated && page <= MAX_PAGES; page++) {
        const result = await forgeRequest<Row[]>(
          client,
          "GET",
          `/user/repos?limit=${PAGE}&page=${page}`,
        )
        if (!result.ok) return result
        rows.push(...result.data)
        // As for issues: a server may cap the page, so read until empty.
        truncated = result.data.length > 0
      }
      return ok({
        repositories: rows.map((row) => ({
          fullName: row.full_name,
          private: row.private,
          archived: Boolean(row.archived),
          ...(row.description ? { description: row.description } : {}),
        })),
        truncated,
      })
    },

    async verifyAccess(repo) {
      const found = await call<{
        default_branch: string
        has_issues?: boolean
        permissions?: { admin?: boolean; push?: boolean; pull?: boolean }
      }>("GET", repo, "")
      if (!found.ok) return found
      const { has_issues, permissions, default_branch } = found.data
      const missing = [
        ...(has_issues === false || !permissions?.push ? ["issues"] : []),
        ...(!permissions?.admin ? ["webhooks"] : []),
      ]
      return ok({ defaultBranch: default_branch, missing })
    },

    verifyWebhook(headers, rawBody, secret) {
      const plain =
        headers.get("x-forgejo-signature") ?? headers.get("x-gitea-signature")
      if (plain) {
        return verifyBody(secret, rawBody, `sha256=${plain}`)
      }
      const prefixed = headers.get("x-hub-signature-256")
      return Boolean(prefixed) && verifyBody(secret, rawBody, prefixed)
    },

    parseWebhook: parseForgejoEvent,

    async ensureWebhook(repo, url, secret) {
      const hooks = await call<{ id: number; config?: { url?: string } }[]>(
        "GET",
        repo,
        `/hooks?limit=${PAGE}`,
      )
      if (!hooks.ok) return hooks
      const config = { url, content_type: "json", secret }
      const events = ["issues", "issue_comment"]
      const existing = hooks.data.find(
        (hook) => hook.config?.url && safeEqual(hook.config.url, url),
      )
      const result = existing
        ? await call<{ id: number }>("PATCH", repo, `/hooks/${existing.id}`, {
            config,
            events,
            active: true,
          })
        : await call<{ id: number }>("POST", repo, "/hooks", {
            type: "gitea",
            config,
            events,
            active: true,
          })
      return result.ok ? ok({ externalId: String(result.data.id) }) : result
    },

    async listIssues(repo, since, state) {
      const issues: GithubIssue[] = []
      let truncated = true
      for (let page = 1; truncated && page <= MAX_PAGES; page++) {
        const query = new URLSearchParams({
          state: state ?? "all",
          type: "issues",
          limit: String(PAGE),
          page: String(page),
          ...(since ? { since: since.toISOString() } : {}),
        })
        const result = await call<GithubIssue[]>(
          "GET",
          repo,
          `/issues?${query}`,
        )
        if (!result.ok) return result
        issues.push(...result.data)
        // A server may cap the page below what was asked: read until empty.
        truncated = result.data.length > 0
      }
      return ok({
        issues: issues.filter((row) => !row.pull_request).map(toIssue),
        truncated,
      })
    },

    async createIssue(repo, input) {
      // Labels are ids here; Kaido's are names, so none are set.
      const result = await call<GithubIssue>("POST", repo, "/issues", {
        title: input.title,
        body: marked(input.body),
      })
      return result.ok ? ok({ issue: toIssue(result.data) }) : result
    },

    async commentOnIssue(repo, number, body) {
      const result = await call<GithubComment>(
        "POST",
        repo,
        `/issues/${number}/comments`,
        { body: marked(body) },
      )
      return result.ok ? ok({ commentId: String(result.data.id) }) : result
    },

    async hasComment(repo, number, mark, since) {
      const query = new URLSearchParams({ since: since.toISOString() })
      const result = await call<GithubComment[]>(
        "GET",
        repo,
        `/issues/${number}/comments?${query}`,
      )
      if (!result.ok) return result
      return ok({
        found: result.data.some((row) => (row.body ?? "").includes(mark)),
      })
    },

    async closeIssue(repo, number): Promise<Result> {
      const result = await call("PATCH", repo, `/issues/${number}`, {
        state: "closed",
      })
      return result.ok ? ok() : result
    },

    // Main branches are read on GitHub only (lib/core/main).
    closePullRequest: async () => fail("INVALID", "Only done on GitHub."),
    readLastPush: async () => fail("INVALID", "Only read on GitHub."),
    commitsSince: async () => fail("INVALID", "Only read on GitHub."),
    readPullFiles: async () => fail("INVALID", "Only read on GitHub."),
    readFiles: async () => fail("INVALID", "Only read on GitHub."),
    findText: async () => fail("INVALID", "Only read on GitHub."),
    searchFiles: async () => fail("INVALID", "Only read on GitHub."),
    readPullStanding: async () => fail("INVALID", "Only read on GitHub."),
    readCheckHistory: async () => fail("INVALID", "Only read on GitHub."),
    readBranchRuns: async () => fail("INVALID", "Only read on GitHub."),
    describeFailure: async () => fail("INVALID", "Only read on GitHub."),

    async listOpenPullRequests(repo) {
      const name = parseRepoName(repo)
      return name
        ? listForgejoPulls(client, name)
        : fail("INVALID", "That is not a repository name.")
    },

    getBranch: unavailable,
    compare: unavailable,
    findPullRequest: unavailable,
    openPullRequest: unavailable,
    getChecks: unavailable,
    readGrant: unavailable,
    mergePullRequest: unavailable,
    getPullRequest: unavailable,
    advanceBranch: unavailable,
    createBranch: unavailable,
    createFirstCommit: unavailable,
    pushEmpty: unavailable,
    deleteBranch: unavailable,
    listBranches: unavailable,
    readBranchUse: unavailable,
    mergeBranch: unavailable,
    addLabels: unavailable,
    findUser: unavailable,
    findUserById: unavailable,
  }
}
