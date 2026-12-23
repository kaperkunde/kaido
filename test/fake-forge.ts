import { fail, ok } from "@kaperkunde/next-kit"

import type {
  ForgeAccount,
  ForgeAdapter,
  ForgeCheckRun,
  ForgeIssue,
  ForgePullRequest,
} from "@/lib/core/contracts/forge"
import { signBody, verifyBody } from "@/lib/core/security/hmac"

/**
 * An in-memory forge. Set up state through its fields; `calls` records what
 * was asked. A webhook is signed with `sign`, and its body is the JSON of a
 * ForgeEvent.
 */
export type FakeForge = ForgeAdapter & {
  calls: { method: string; repo: string; args: unknown[] }[]
  issues: Map<string, ForgeIssue[]>
  comments: { repo: string; number: number; body: string }[]
  /** Branch names that exist, as "repo:branch". */
  branches: Set<string>
  /** By "repo:head", or "repo:base...head" for one comparison. */
  diffs: Map<string, { files: string[]; additions: number; deletions: number }>
  pullRequests: (ForgePullRequest & {
    repo: string
    title: string
    body: string
    labels: string[]
  })[]
  /** Accounts by lower-case login. */
  users: Map<string, ForgeAccount>
  /** A branch's head when it moved, as "repo:branch"; "sha:<branch>" else. */
  heads: Map<string, string>
  /** Checks by branch or commit; passed when not set. */
  checks: Map<string, ForgeCheckRun[]>
  sign(body: string, secret: string): string
}

export function fakeForge(): FakeForge {
  let id = 0
  const issuesOf = (repo: string) => {
    const list = forge.issues.get(repo) ?? []
    forge.issues.set(repo, list)
    return list
  }
  const headOf = (repo: string, branch: string) =>
    forge.heads.get(`${repo}:${branch}`) ?? `sha:${branch}`
  /** A commit is read as the branch it is the head of. */
  const branchOf = (ref: string) => ref.replace(/^sha:/, "")
  const record = (method: string, repo: string, ...args: unknown[]) =>
    forge.calls.push({ method, repo, args })

  const forge: FakeForge = {
    calls: [],
    issues: new Map(),
    comments: [],
    branches: new Set(),
    diffs: new Map(),
    pullRequests: [],
    checks: new Map(),
    users: new Map(),
    heads: new Map(),
    sign: (body, secret) => signBody(secret, body),

    async listRepositories() {
      record("listRepositories", "")
      return ok({ repositories: [], truncated: false })
    },
    async verifyAccess(repo) {
      record("verifyAccess", repo)
      return ok({ defaultBranch: "main", missing: [] })
    },
    verifyWebhook(headers, rawBody, secret) {
      return verifyBody(secret, rawBody, headers.get("x-hub-signature-256"))
    },
    parseWebhook(_headers, body) {
      return body as ReturnType<ForgeAdapter["parseWebhook"]>
    },
    async ensureWebhook(repo, url) {
      record("ensureWebhook", repo, url)
      return ok({ externalId: "hook_1" })
    },
    async listIssues(repo, since, state) {
      record("listIssues", repo, since, state)
      return ok({
        issues: issuesOf(repo).filter(
          (issue) =>
            (!since || issue.updatedAt >= since) &&
            (!state || issue.state === state),
        ),
      })
    },
    async createIssue(repo, input) {
      record("createIssue", repo, input)
      const list = issuesOf(repo)
      const number = list.length + 1
      const issue: ForgeIssue = {
        number,
        title: input.title,
        body: input.body,
        labels: input.labels ?? [],
        state: "open",
        url: `https://forge.example/${repo}/issues/${number}`,
        author: "kaido",
        isBot: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      }
      list.push(issue)
      return ok({ issue })
    },
    async commentOnIssue(repo, number, body) {
      record("commentOnIssue", repo, number, body)
      forge.comments.push({ repo, number, body })
      return ok({ commentId: String(++id) })
    },
    async closeIssue(repo, number) {
      record("closeIssue", repo, number)
      const issue = issuesOf(repo).find((row) => row.number === number)
      if (issue) issue.state = "closed"
      return ok()
    },
    async getBranch(repo, name) {
      record("getBranch", repo, name)
      return ok({
        branch: forge.branches.has(`${repo}:${name}`)
          ? { name, sha: headOf(repo, name) }
          : null,
      })
    },
    async compare(repo, base, head) {
      record("compare", repo, base, head)
      return ok(
        forge.diffs.get(`${repo}:${branchOf(base)}...${branchOf(head)}`) ??
          forge.diffs.get(`${repo}:${branchOf(head)}`) ?? {
            files: ["src/index.ts"],
            additions: 1,
            deletions: 1,
          },
      )
    },
    async listOpenPullRequests(repo) {
      record("listOpenPullRequests", repo)
      return ok({ pullRequests: [], truncated: false })
    },
    async findPullRequest(repo, headBranch) {
      record("findPullRequest", repo, headBranch)
      return ok({
        pullRequest:
          forge.pullRequests.find(
            (pr) => pr.repo === repo && pr.head === headBranch,
          ) ?? null,
      })
    },
    async openPullRequest(repo, input) {
      record("openPullRequest", repo, input)
      const number = forge.pullRequests.length + 1
      const pullRequest = {
        ...input,
        repo,
        labels: input.labels ?? [],
        number,
        url: `https://forge.example/${repo}/pull/${number}`,
        state: "open" as const,
        merged: false,
      }
      forge.pullRequests.push(pullRequest)
      return ok({ pullRequest })
    },
    async getChecks(repo, ref) {
      record("getChecks", repo, ref)
      const runs =
        forge.checks.get(ref) ?? forge.checks.get(branchOf(ref)) ?? []
      const state = runs.some((run) => run.state === "failed")
        ? "failed"
        : runs.some((run) => run.state === "pending")
          ? "pending"
          : "passed"
      return ok({ state, runs })
    },
    async mergePullRequest(repo, number, headSha) {
      record("mergePullRequest", repo, number, headSha)
      const pr = forge.pullRequests.find((row) => row.number === number)
      if (!pr) return fail("NOT_FOUND", "No such pull request.")
      if (headOf(repo, pr.head) !== headSha) {
        return fail("CONFLICT", "The branch moved.")
      }
      pr.merged = true
      pr.state = "closed"
      return ok({ sha: "merged123" })
    },
    async addLabels(repo, number, labels) {
      record("addLabels", repo, number, labels)
      forge.pullRequests
        .find((row) => row.number === number)
        ?.labels.push(...labels)
      return ok()
    },
    async findUser(login) {
      record("findUser", "", login)
      return ok({ account: forge.users.get(login.toLowerCase()) ?? null })
    },
    async findUserById(id) {
      record("findUserById", "", id)
      const account = [...forge.users.values()].find((user) => user.id === id)
      return ok({ account: account ?? null })
    },
  }
  return forge
}
