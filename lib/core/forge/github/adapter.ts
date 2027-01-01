import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type {
  ForgeAdapter,
  ForgeCheckRun,
  ForgeGrant,
  ForgePullRequest,
  RefusalCode,
  RepoName,
} from "@/lib/core/contracts/forge"
import { verifyBody } from "@/lib/core/security/hmac"

import { forgeList, forgeRequest, type ForgeClient } from "../http"
import { marked } from "../marker"
import { parseRepoName } from "../repo-name"
import {
  parseGithubEvent,
  toIssue,
  type GithubComment,
  type GithubIssue,
} from "./events"
import { describeGithubFailure, readGithubBranches } from "./branches"
import { searchGithubFiles } from "./files"
import { listGithubBranches } from "./refs"
import { readGithubTexts } from "./texts"
import { readGithubHistory } from "./history"
import { listGithubPulls } from "./pulls"
import { readGithubStanding } from "./standing"
import { readStopped } from "./stopped"

/** GitHub caps a comparison's file list here; a longer one is incomplete. */
const COMPARE_FILES_MAX = 300

type GithubPull = {
  number: number
  html_url: string
  state: string
  merged?: boolean
  merged_at?: string | null
  head: { ref: string }
  base: { ref: string }
}

type GithubPullState = {
  state: string
  merged?: boolean
  merged_at?: string | null
  /** Of an open one it is only a trial. */
  merge_commit_sha?: string | null
  draft?: boolean
  title: string
  body?: string | null
  user: { login: string } | null
  head: { ref: string; sha: string; repo: { full_name?: string } | null }
  base: { ref: string }
  mergeable?: boolean | null
  mergeable_state?: string
  created_at: string
  updated_at: string
}

const toPull = (pr: GithubPull): ForgePullRequest => ({
  number: pr.number,
  url: pr.html_url,
  state: pr.state === "closed" ? "closed" : "open",
  merged: Boolean(pr.merged ?? pr.merged_at),
  head: pr.head.ref,
  base: pr.base.ref,
})

const refPath = (ref: string) =>
  ref.split("/").map(encodeURIComponent).join("/")

/** Places one search gives. */
const PLACES_MAX = 10

const PASSED = new Set(["success", "neutral", "skipped"])

/**
 * A check run before its job starts. Not "waiting": that one needs a person to
 * let it go on.
 */
const NOT_STARTED = new Set(["queued", "pending", "requested"])

/** GitHub's words for a branch rule, which it has no code for. */
const RULE =
  /approving reviews?|reviews? (is|are) required|changes requested|code owner|rule violation|protected branch|branch protection|required status check|\brulesets?\b/i

export function githubAdapter({
  client,
  withWorkflows,
  readGrant,
  missing,
}: {
  client: ForgeClient
  /** May change workflow files in this repository. Null: not permitted. */
  withWorkflows: (
    repo: RepoName,
  ) => Promise<Result<{ client: ForgeClient | null }>>
  readGrant: () => Promise<Result<ForgeGrant>>
  /** The permissions the installation lacks. */
  missing: () => Promise<Result<{ missing: string[] }>>
}): ForgeAdapter {
  const path = (repo: RepoName, rest = ""): Result<{ path: string }> => {
    const name = parseRepoName(repo)
    return name
      ? ok({ path: `/repos/${name}${rest}` })
      : fail("INVALID", "That is not a repository name.")
  }

  async function call<T>(
    method: string,
    repo: RepoName,
    rest: string,
    body?: unknown,
    {
      as = client,
      onRefused,
    }: { as?: ForgeClient; onRefused?: (said: string | null) => void } = {},
  ) {
    const to = path(repo, rest)
    if (!to.ok) return to
    return forgeRequest<T>(as, method, to.path, body, undefined, onRefused)
  }

  async function list<T>(
    repo: RepoName,
    rest: string,
    pick?: (data: unknown) => T[],
  ) {
    const to = path(repo, rest)
    if (!to.ok) return to
    return forgeList<T>(client, to.path, pick)
  }

  /**
   * GitHub takes a workflow file that another branch has already, as the
   * session's has: the permission is only used where it does not.
   */
  async function withPermission<T extends object>(
    repo: RepoName,
    options: { workflows: boolean } | undefined,
    send: (more: {
      as?: ForgeClient
      onRefused: (said: string | null) => void
    }) => Promise<Result<T>>,
  ): Promise<Result<T, RefusalCode>> {
    let said: string | null = null
    const onRefused = (reason: string | null) => {
      said = reason
    }
    const result = await send({ onRefused })
    if (result.ok) return result
    const refused =
      result.code === "FORBIDDEN" ||
      (result.code === "INVALID" && /workflow/i.test(said ?? ""))
    if (!options?.workflows || !refused) return result
    const wide = await withWorkflows(repo)
    if (!wide.ok) return wide
    if (!wide.client) return fail<RefusalCode>("NO_WORKFLOWS", result.message)
    return send({ as: wide.client, onRefused })
  }

  /** A commit without changes on top of this one, on no branch yet. */
  const emptyCommit = async (
    repo: RepoName,
    sha: string,
    message: string,
  ): Promise<Result<{ sha: string }>> => {
    const from = await call<{ tree: { sha: string } }>(
      "GET",
      repo,
      `/git/commits/${refPath(sha)}`,
    )
    if (!from.ok) return from
    const made = await call<{ sha: string }>("POST", repo, "/git/commits", {
      message,
      tree: from.data.tree.sha,
      parents: [sha],
    })
    return made.ok ? ok({ sha: made.data.sha }) : made
  }

  const addLabels = async (
    repo: RepoName,
    number: number,
    labels: string[],
  ): Promise<Result> => {
    const result = await call("POST", repo, `/issues/${number}/labels`, {
      labels,
    })
    return result.ok ? ok() : result
  }

  async function account(path: string) {
    const result = await forgeRequest<{
      id: number
      login: string
      type?: string
      avatar_url?: string
      created_at?: string
    }>(client, "GET", path)
    if (!result.ok) {
      return result.code === "NOT_FOUND" ? ok({ account: null }) : result
    }
    const user = result.data
    return ok({
      account: {
        id: String(user.id),
        login: user.login,
        type: user.type ?? "User",
        avatarUrl: user.avatar_url ?? null,
        createdAt: user.created_at ? new Date(user.created_at) : null,
      },
    })
  }

  return {
    async listRepositories() {
      type Row = {
        full_name: string
        private: boolean
        archived?: boolean
        description?: string | null
      }
      const result = await forgeList<Row>(
        client,
        "/installation/repositories?per_page=100",
        (data) => (data as { repositories: Row[] }).repositories,
      )
      if (!result.ok) return result
      return ok({
        repositories: result.rows.map((row) => ({
          fullName: row.full_name,
          private: row.private,
          archived: Boolean(row.archived),
          ...(row.description ? { description: row.description } : {}),
        })),
        truncated: result.truncated,
      })
    },

    async verifyAccess(repo) {
      const access = await missing()
      if (!access.ok) return access
      const found = await call<{ default_branch: string }>("GET", repo, "")
      if (!found.ok) return found
      return ok({
        defaultBranch: found.data.default_branch,
        missing: access.missing,
      })
    },

    readGrant,

    verifyWebhook: (headers, rawBody, secret) =>
      verifyBody(secret, rawBody, headers.get("x-hub-signature-256")),

    parseWebhook: parseGithubEvent,

    // The App carries the webhook; there is none to make per repository.
    ensureWebhook: async () => ok({ externalId: "github-app" }),

    async listIssues(repo, since, state) {
      const query = new URLSearchParams({
        state: state ?? "all",
        sort: "updated",
        direction: "asc",
        per_page: "100",
        ...(since ? { since: since.toISOString() } : {}),
      })
      const result = await list<GithubIssue>(repo, `/issues?${query}`)
      if (!result.ok) return result
      return ok({
        issues: result.rows.filter((row) => !row.pull_request).map(toIssue),
        truncated: result.truncated,
      })
    },

    async createIssue(repo, input) {
      const result = await call<GithubIssue>("POST", repo, "/issues", {
        title: input.title,
        body: marked(input.body),
        ...(input.labels ? { labels: input.labels } : {}),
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
      const result = await list<GithubComment>(
        repo,
        `/issues/${number}/comments?${query}`,
      )
      if (!result.ok) return result
      return ok({
        found: result.rows.some((row) => (row.body ?? "").includes(mark)),
      })
    },

    async closeIssue(repo, number) {
      const result = await call("PATCH", repo, `/issues/${number}`, {
        state: "closed",
      })
      return result.ok ? ok() : result
    },

    async getBranch(repo, name) {
      const result = await call<{ name: string; commit: { sha: string } }>(
        "GET",
        repo,
        `/branches/${encodeURIComponent(name)}`,
      )
      if (result.ok) {
        const { name: found, commit } = result.data
        return ok({ branch: { name: found, sha: commit.sha } })
      }
      if (result.code !== "NOT_FOUND") return result
      // No branch, or no repository: only the first is an answer.
      const there = await call("GET", repo, "")
      return there.ok ? ok({ branch: null }) : there
    },

    async compare(repo, base, head) {
      const result = await call<{
        files?: {
          filename: string
          previous_filename?: string
          patch?: string
          additions: number
          deletions: number
        }[]
      }>("GET", repo, `/compare/${refPath(base)}...${refPath(head)}`)
      if (!result.ok) return result
      const files = result.data.files ?? []
      if (files.length >= COMPARE_FILES_MAX) {
        return fail("TOO_LARGE", "The change is too large to check.")
      }
      return ok({
        // A rename touches both paths.
        files: files.flatMap((file) =>
          file.previous_filename
            ? [file.previous_filename, file.filename]
            : [file.filename],
        ),
        additions: files.reduce((sum, file) => sum + file.additions, 0),
        deletions: files.reduce((sum, file) => sum + file.deletions, 0),
        changes: files.map((file) => ({
          path: file.filename,
          patch: file.patch ?? null,
          ...(file.previous_filename ? { from: file.previous_filename } : {}),
        })),
      })
    },

    async readPullFiles(repo, number) {
      const result = await list<{
        filename: string
        previous_filename?: string
        patch?: string
      }>(repo, `/pulls/${number}/files?per_page=100`)
      if (!result.ok) return result
      return ok({
        files: result.rows.map((row) => ({
          path: row.filename,
          patch: row.patch ?? null,
          ...(row.previous_filename ? { from: row.previous_filename } : {}),
        })),
      })
    },

    readFiles: (repo, input) => readGithubTexts(client, repo, input),

    async findText(repo, text) {
      const name = parseRepoName(repo)
      // It goes into a search: nothing in it may read as another condition.
      if (!name || !/^[\w@./-]+$/.test(text)) {
        return fail("INVALID", "That cannot be searched for.")
      }
      const query = encodeURIComponent(`"${text}" repo:${name}`)
      const result = await forgeRequest<{
        items: { path: string; text_matches?: { fragment: string }[] }[]
      }>(
        client,
        "GET",
        `/search/code?per_page=${PLACES_MAX}&q=${query}`,
        undefined,
        "application/vnd.github.text-match+json",
      )
      if (!result.ok) return result
      return ok({
        places: result.data.items.map((item) => ({
          path: item.path,
          lines: (item.text_matches ?? [])
            .map((row) => row.fragment)
            .join("\n"),
        })),
      })
    },

    searchFiles: (repo, input) => searchGithubFiles(client, repo, input),

    async commitsSince(repo, base, head) {
      type Commit = {
        sha: string
        author: { login?: string } | null
        committer: { login?: string } | null
        commit: {
          message: string
          committer?: { date?: string } | null
          verification?: { verified: boolean; reason?: string }
        }
      }
      const result = await list<Commit>(
        repo,
        `/compare/${refPath(base)}...${refPath(head)}?per_page=100`,
        (data) => (data as { commits: Commit[] }).commits,
      )
      if (!result.ok) return result
      if (result.truncated) {
        return fail("TOO_LARGE", "There are too many commits to read.")
      }
      return ok({
        commits: result.rows.map((row) => ({
          sha: row.sha,
          author: row.author?.login ?? null,
          committer: row.committer?.login ?? null,
          verified: row.commit.verification?.verified ?? false,
          ...(row.commit.verification?.reason === "unsigned"
            ? { unsigned: true }
            : {}),
          message: row.commit.message,
          ...(row.commit.committer?.date
            ? { at: new Date(row.commit.committer.date) }
            : {}),
        })),
      })
    },

    async readLastPush(repo, branch) {
      const query = new URLSearchParams({
        ref: `refs/heads/${branch}`,
        direction: "desc",
        per_page: "1",
      })
      const result = await call<
        {
          after: string
          timestamp: string
          actor: { login: string } | null
        }[]
      >("GET", repo, `/activity?${query}`)
      if (!result.ok) return result
      const [last] = result.data
      return ok({
        push: last
          ? {
              sha: last.after,
              by: last.actor?.login ?? null,
              at: new Date(last.timestamp),
            }
          : null,
      })
    },

    listOpenPullRequests: (repo) => listGithubPulls(client, repo),

    readPullStanding: (repo, number) =>
      readGithubStanding(client, repo, number),

    readCheckHistory: (repo, input) => readGithubHistory(client, repo, input),

    readBranchRuns: (repo, input) => readGithubBranches(client, repo, input),

    describeFailure: (_repo, suiteId, check) =>
      describeGithubFailure(client, suiteId, check),

    async findPullRequest(repo, headBranch, base) {
      const owner = repo.split("/")[0]
      const query = new URLSearchParams({
        state: "all",
        head: `${owner}:${headBranch}`,
        ...(base ? { base } : {}),
      })
      const result = await call<GithubPull[]>("GET", repo, `/pulls?${query}`)
      if (!result.ok) return result
      const [first] = result.data
      return ok({ pullRequest: first ? toPull(first) : null })
    },

    async openPullRequest(repo, { labels, ...input }) {
      const result = await call<GithubPull>("POST", repo, "/pulls", input)
      if (!result.ok) return result
      if (labels?.length) {
        // The pull request exists: a missing label does not undo that.
        await addLabels(repo, result.data.number, labels)
      }
      return ok({ pullRequest: toPull(result.data) })
    },

    async getChecks(repo, ref) {
      const at = `/commits/${refPath(ref)}`
      type Run = {
        name: string
        node_id?: string
        status: string
        conclusion: string | null
        html_url: string | null
        started_at?: string | null
        completed_at?: string | null
      }
      const checks = await list<Run>(
        repo,
        `${at}/check-runs?per_page=100`,
        (data) => (data as { check_runs: Run[] }).check_runs,
      )
      if (!checks.ok) return checks
      type Status = {
        context: string
        state: string
        target_url: string | null
        created_at?: string | null
      }
      const statuses = await list<Status>(
        repo,
        `${at}/status?per_page=100`,
        (data) => (data as { statuses: Status[] }).statuses,
      )
      if (!statuses.ok) return statuses
      if (checks.truncated || statuses.truncated) {
        return fail("UNAVAILABLE", "There are too many checks to read.")
      }
      // One that ran into its own time limit is cancelled too, and only its
      // notes tell the two apart.
      const cancelled = checks.rows.filter(
        (run) => run.conclusion === "cancelled",
      )
      const found = await readStopped(
        client,
        cancelled.flatMap((run) => run.node_id ?? []),
      )
      if (!found.ok) return found
      const isStopped = (run: Run) =>
        run.conclusion === "cancelled" && found.stopped.has(run.node_id ?? "")
      // A newer event on the same commit cancels a job and starts it anew. One
      // that was skipped did not run in its place.
      const counted = checks.rows.filter(
        (run) =>
          !isStopped(run) ||
          !checks.rows.some(
            (one) =>
              one.name === run.name &&
              !isStopped(one) &&
              one.conclusion !== "skipped",
          ),
      )
      const runs: ForgeCheckRun[] = [
        ...counted.map((run) => ({
          name: run.name,
          url: run.html_url,
          // REST gives no id of the suite that GraphQL takes.
          suiteId: run.node_id ?? null,
          state:
            run.status !== "completed" || isStopped(run)
              ? ("pending" as const)
              : PASSED.has(run.conclusion ?? "")
                ? ("passed" as const)
                : ("failed" as const),
          ...(NOT_STARTED.has(run.status) ? { queued: true } : {}),
          ...(run.conclusion === "skipped" ? { skipped: true } : {}),
          ...(run.conclusion === "cancelled" ? { cancelled: true } : {}),
          ...(isStopped(run) ? { stopped: true } : {}),
          // One in the queue can have a start too: when it was made.
          ...(run.started_at && !NOT_STARTED.has(run.status)
            ? { startedAt: new Date(run.started_at) }
            : {}),
          ...(run.completed_at
            ? { finishedAt: new Date(run.completed_at) }
            : {}),
        })),
        ...statuses.rows.map((status) => ({
          name: status.context,
          url: status.target_url,
          suiteId: null,
          state:
            status.state === "success"
              ? ("passed" as const)
              : status.state === "pending"
                ? ("pending" as const)
                : ("failed" as const),
          // Each one is a new status, so this is when it came to be so.
          ...(status.created_at
            ? {
                [status.state === "pending" ? "startedAt" : "finishedAt"]:
                  new Date(status.created_at),
              }
            : {}),
        })),
      ]
      const state = runs.some((run) => run.state === "failed")
        ? "failed"
        : runs.some((run) => run.state === "pending")
          ? "pending"
          : "passed"
      return ok({ state, runs })
    },

    async getPullRequest(repo, number) {
      const result = await call<GithubPullState>(
        "GET",
        repo,
        `/pulls/${number}`,
      )
      if (!result.ok) return result
      const pr = result.data
      return ok({
        pullRequest: {
          state: pr.state === "closed" ? "closed" : "open",
          merged: Boolean(pr.merged),
          ...(pr.merged_at ? { mergedAt: new Date(pr.merged_at) } : {}),
          ...(pr.merged && pr.merge_commit_sha
            ? { mergeCommit: pr.merge_commit_sha }
            : {}),
          draft: Boolean(pr.draft),
          title: pr.title,
          body: pr.body ?? "",
          author: pr.user?.login ?? "ghost",
          head: pr.head.ref,
          headSha: pr.head.sha,
          base: pr.base.ref,
          ownBranch:
            pr.head.repo?.full_name?.toLowerCase() === repo.toLowerCase(),
          mergeable: pr.mergeable ?? null,
          blocked: pr.mergeable_state === "blocked",
          createdAt: new Date(pr.created_at),
          updatedAt: new Date(pr.updated_at),
        },
      })
    },

    async advanceBranch(repo, branch, sha, options) {
      const moved = await withPermission(repo, options, (more) =>
        call(
          "PATCH",
          repo,
          `/git/refs/heads/${refPath(branch)}`,
          { sha, force: false },
          more,
        ),
      )
      return moved.ok ? ok() : moved
    },

    async createBranch(repo, name, sha, options) {
      let at = sha
      if (options) {
        const made = await emptyCommit(repo, sha, options.empty)
        if (!made.ok) return made
        at = made.sha
      }
      const result = await call("POST", repo, "/git/refs", {
        ref: `refs/heads/${name}`,
        sha: at,
      })
      return result.ok ? ok({ sha: at }) : result
    },

    // GitHub refuses blobs, commits and refs in an empty repository, but not this.
    async createFirstCommit(repo, { path: file, text, message }) {
      const result = await call<{ commit: { sha: string } }>(
        "PUT",
        repo,
        `/contents/${refPath(file)}`,
        { message, content: Buffer.from(text).toString("base64") },
      )
      return result.ok ? ok({ sha: result.data.commit.sha }) : result
    },

    async pushEmpty(repo, branch, sha, message) {
      const made = await emptyCommit(repo, sha, message)
      if (!made.ok) return made
      const moved = await call(
        "PATCH",
        repo,
        `/git/refs/heads/${refPath(branch)}`,
        { sha: made.sha, force: false },
      )
      return moved.ok ? ok({ sha: made.sha }) : moved
    },

    listBranches: (repo) => listGithubBranches(client, repo),

    async readBranchUse(repo, name) {
      const about = await call<{ default_branch: string }>("GET", repo, "")
      if (!about.ok) return about
      const openPull = async (query: Record<string, string>) =>
        call<unknown[]>(
          "GET",
          repo,
          `/pulls?${new URLSearchParams({ state: "open", per_page: "1", ...query })}`,
        )
      const from = await openPull({ head: `${repo.split("/")[0]}:${name}` })
      if (!from.ok) return from
      const into = await openPull({ base: name })
      if (!into.ok) return into
      // Last, so that the commit is as new as can be.
      const found = await call<{ protected: boolean; commit: { sha: string } }>(
        "GET",
        repo,
        `/branches/${encodeURIComponent(name)}`,
      )
      if (!found.ok) {
        return found.code === "NOT_FOUND" ? ok({ use: null }) : found
      }
      return ok({
        use: {
          sha: found.data.commit.sha,
          isDefault: about.data.default_branch === name,
          isProtected: found.data.protected,
          openPull: from.data.length + into.data.length > 0,
        },
      })
    },

    async deleteBranch(repo, name) {
      const result = await call(
        "DELETE",
        repo,
        `/git/refs/heads/${refPath(name)}`,
      )
      if (result.ok) return ok()
      if (result.code !== "NOT_FOUND" && result.code !== "INVALID") {
        return result
      }
      // GitHub answers "invalid" for a branch that is not there.
      const there = await call("GET", repo, `/git/ref/heads/${refPath(name)}`)
      return !there.ok && there.code === "NOT_FOUND" ? ok() : result
    },

    async mergeBranch(repo, { into, from, message }, options) {
      const result = await withPermission(repo, options, (more) =>
        call<{ sha: string } | null>(
          "POST",
          repo,
          "/merges",
          {
            base: into,
            head: from,
            ...(message ? { commit_message: message } : {}),
          },
          more,
        ),
      )
      // Without a body: it had everything already.
      return result.ok ? ok({ sha: result.data?.sha ?? null }) : result
    },

    async closePullRequest(repo, number) {
      const result = await call("PATCH", repo, `/pulls/${number}`, {
        state: "closed",
      })
      return result.ok ? ok() : result
    },

    async mergePullRequest(repo, number, headSha, options) {
      let method: "squash" | "merge" | "rebase" | undefined
      if (options?.squashFirst) {
        const found = await call<{
          allow_squash_merge?: boolean
          allow_merge_commit?: boolean
          allow_rebase_merge?: boolean
        }>("GET", repo, "")
        if (!found.ok) return found
        const allowed = found.data
        method =
          allowed.allow_squash_merge !== false
            ? "squash"
            : allowed.allow_merge_commit !== false
              ? "merge"
              : "rebase"
      }
      const wide = options?.workflows ? await withWorkflows(repo) : null
      if (wide && !wide.ok) return wide
      let said: string | null = null
      const result = await call<{ sha: string }>(
        "PUT",
        repo,
        `/pulls/${number}/merge`,
        { sha: headSha, ...(method ? { merge_method: method } : {}) },
        {
          as: wide?.client ?? undefined,
          onRefused: (reason) => (said = reason),
        },
      )
      if (result.ok) return ok({ sha: result.data.sha })
      const { code, message } = result
      if (code === "UNAVAILABLE" || code === "RATE_LIMITED") return result
      const why: RefusalCode =
        said && RULE.test(said)
          ? "RULE"
          : code === "FORBIDDEN" && wide?.client === null
            ? "NO_WORKFLOWS"
            : code
      return fail<RefusalCode>(why, message, { said })
    },

    addLabels,

    findUser: (login) => account(`/users/${encodeURIComponent(login)}`),
    findUserById: async (id) =>
      /^\d+$/.test(id) ? account(`/user/${id}`) : ok({ account: null }),
  }
}
