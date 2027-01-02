import { fail, ok } from "@kaperkunde/next-kit"

import type {
  ForgeAccount,
  ForgeAdapter,
  ForgeBranch,
  ForgeBranchRun,
  ForgeCheckHistory,
  ForgeCommit,
  ForgeCheckRun,
  ForgeFileChange,
  ForgeIssue,
  ForgePlace,
  ForgePullRequest,
  ForgeRepository,
  RefusalCode,
} from "@/lib/core/contracts/forge"
import { signBody, verifyBody } from "@/lib/core/security/hmac"

/**
 * An in-memory forge. Set up state through its fields; `calls` records what
 * was asked. A webhook is signed with `sign`, and its body is the JSON of a
 * ForgeEvent.
 */
export type FakeForge = ForgeAdapter & {
  calls: { method: string; repo: string; args: unknown[] }[]
  /** What the sign-in reaches. */
  repositories: ForgeRepository[]
  /** While true, the list of them cannot be read. */
  refuseList: boolean
  issues: Map<string, ForgeIssue[]>
  comments: { repo: string; number: number; body: string }[]
  /** Branch names that exist, as "repo:branch". */
  branches: Set<string>
  /** What the list of branches says of one, as "repo:branch". */
  branchFacts: Map<string, Partial<ForgeBranch>>
  /** As "repo:branch". */
  protectedBranches: Set<string>
  /** While true, a branch cannot be deleted. */
  refuseDelete: boolean
  /** By "repo:head", or "repo:base...head" for one comparison. */
  diffs: Map<
    string,
    {
      files: string[]
      additions: number
      deletions: number
      changes?: ForgeFileChange[]
    }
  >
  /** What pull requests change, by "repo#number". Null: it cannot be read. */
  patches: Map<string, ForgeFileChange[] | null>
  /**
   * Files before and after any change, by "repo:path". Null: not there, or as
   * a whole entry, not readable.
   */
  texts: Map<string, { before: string | null; after: string | null } | null>
  /** The same where it matters at which `head`: by that, then by path. */
  textsAt: Map<
    string,
    Record<string, { before: string | null; after: string | null }>
  >
  /** While true, they cannot be read for now. */
  refuseTexts: boolean
  /** Where the search finds a text. Null: it cannot be searched. */
  places: Map<string, ForgePlace[] | null>
  /** Where the files have a text. Null: they cannot be read. */
  inFiles: Map<string, ForgePlace[] | null>
  /** By "repo:base...head". Null: they cannot be read. */
  commits: Map<string, ForgeCommit[] | null>
  /** Who pushed a branch's head last, as "repo:branch"; nobody known else. */
  pushers: Map<string, string>
  /** When a branch was last pushed, as "repo:branch"; long ago else. */
  pushedAt: Map<string, Date>
  pullRequests: (ForgePullRequest & {
    repo: string
    title: string
    body: string
    labels: string[]
  })[]
  /** Pull requests somebody else opened, by "repo#number". */
  openPulls: Map<
    string,
    {
      state: "open" | "closed"
      merged: boolean
      mergedAt?: Date
      mergeCommit?: string
      draft: boolean
      title: string
      body?: string
      author: string
      head: string
      /** Its last commit, where its branch moved on after the merge. */
      headSha?: string
      base: string
      ownBranch: boolean
      isBot?: boolean
      mergeable: boolean | null
      blocked: boolean
      updatedAt?: Date
      headByPerson: boolean
      labels?: string[]
      review?: "changes" | "required"
      /** Who opened it may not write here. */
      outsider?: boolean
      reopened?: boolean
    }
  >
  refuseAdvance: boolean
  /** Moving a branch to a workflow change takes the permission too. */
  guardsBranches: boolean
  refuseMerge: boolean
  /** The forge's own reason and kind for that. */
  refusal: { code: RefusalCode; said: string | null } | null
  /** The App may change workflow files. */
  workflows: boolean
  refuseComment: boolean
  /** What cannot be merged into any branch: a branch or a commit. */
  clash: string | null
  /** Runs while a comparison is under way. */
  whileComparing?: () => Promise<unknown>
  /** Accounts by lower-case login. */
  users: Map<string, ForgeAccount>
  /** A branch's head when it moved, as "repo:branch"; "sha:<branch>" else. */
  heads: Map<string, string>
  /** Checks by branch or commit; passed when not set. */
  checks: Map<string, ForgeCheckRun[]>
  /** Runs on main branches, by "repo:branch". The default one is "main". */
  branchRuns: Map<string, ForgeBranchRun[]>
  /** Which checks normally run. Null: it cannot be read. */
  history: ForgeCheckHistory | null
  /** Why a run failed, by suite. */
  failures: Map<
    string,
    { step: string | null; output: string | null; setup?: boolean }
  >
  /**
   * What a merge or an advance brought into a commit: every commit in it. Only
   * for branches made by `createBranch`, whose commits all differ.
   */
  contents: Map<string, string[]>
  /** The checks of a commit made there, by what is in it. */
  checksOn?: (contents: string[], sha: string) => ForgeCheckRun[] | undefined
  /** Pairs of commits that clash in one branch. */
  clashing: [string, string][]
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
    repositories: [],
    refuseList: false,
    issues: new Map(),
    comments: [],
    branches: new Set(),
    branchFacts: new Map(),
    protectedBranches: new Set(),
    refuseDelete: false,
    diffs: new Map(),
    patches: new Map(),
    texts: new Map(),
    textsAt: new Map(),
    refuseTexts: false,
    places: new Map(),
    inFiles: new Map(),
    commits: new Map(),
    pushers: new Map(),
    pushedAt: new Map(),
    pullRequests: [],
    checks: new Map(),
    openPulls: new Map(),
    refuseAdvance: false,
    guardsBranches: false,
    refuseMerge: false,
    refusal: null,
    workflows: true,
    refuseComment: false,
    clash: null,
    users: new Map(),
    heads: new Map(),
    branchRuns: new Map(),
    history: { own: null, merged: [] },
    failures: new Map(),
    contents: new Map(),
    clashing: [],
    sign: (body, secret) => signBody(secret, body),

    async listRepositories() {
      record("listRepositories", "")
      return forge.refuseList
        ? fail("UNAVAILABLE", "The forge did not answer.")
        : ok({ repositories: forge.repositories, truncated: false })
    },
    async verifyAccess(repo) {
      record("verifyAccess", repo)
      return ok({ defaultBranch: "main", missing: [] })
    },
    async readGrant() {
      record("readGrant", "")
      return ok({
        workflows: forge.workflows,
        appPage:
          "https://github.com/organizations/acme/settings/apps/kaido-test/permissions",
        installationPage:
          "https://github.com/organizations/acme/settings/installations/99",
      })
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
      if (forge.refuseComment) return fail("FORBIDDEN", "The forge said no.")
      forge.comments.push({ repo, number, body })
      return ok({ commentId: String(++id) })
    },
    async hasComment(repo, number, mark) {
      record("hasComment", repo, number, mark)
      return ok({
        found: forge.comments.some(
          (one) => one.number === number && one.body.includes(mark),
        ),
      })
    },
    async closeIssue(repo, number) {
      record("closeIssue", repo, number)
      const issue = issuesOf(repo).find((row) => row.number === number)
      if (issue) issue.state = "closed"
      // A forge takes a pull request for an issue here.
      const pull = forge.openPulls.get(`${repo}#${number}`)
      if (pull) pull.state = "closed"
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
      await forge.whileComparing?.()
      const diff = forge.diffs.get(
        `${repo}:${branchOf(base)}...${branchOf(head)}`,
      ) ??
        forge.diffs.get(`${repo}:${branchOf(head)}`) ?? {
          files: ["src/index.ts"],
          additions: 1,
          deletions: 1,
        }
      return diff.files.length >= 300
        ? fail("TOO_LARGE", "The change is too large to check.")
        : ok(diff)
    },
    async listOpenPullRequests(repo) {
      record("listOpenPullRequests", repo)
      const pullRequests = [...forge.openPulls]
        .filter(
          ([key, pr]) => key.startsWith(`${repo}#`) && pr.state === "open",
        )
        .map(([key, pr]) => {
          const runs = forge.checks.get(headOf(repo, pr.head)) ?? []
          return {
            number: Number(key.split("#")[1]),
            title: pr.title,
            author: pr.author,
            isBot: pr.isBot ?? false,
            draft: pr.draft,
            ...(pr.draft ? { body: pr.body ?? "" } : {}),
            base: pr.base,
            head: pr.head,
            ownBranch: pr.ownBranch,
            headSha: headOf(repo, pr.head),
            headByPerson: pr.headByPerson,
            labels: pr.labels ?? [],
            review: pr.review ?? null,
            checks: runs.some((run) => run.state === "failed")
              ? ("failed" as const)
              : runs.some((run) => run.state === "pending" && !run.stopped)
                ? ("running" as const)
                : runs.some((run) => run.stopped)
                  ? ("cancelled" as const)
                  : runs.length
                    ? ("passed" as const)
                    : ("none" as const),
            // Some failed, and others are still to come.
            ...(runs.some((run) => run.state === "failed")
              ? {
                  pending: runs
                    .filter((run) => run.state === "pending" && !run.stopped)
                    .map((run) => run.name),
                }
              : {}),
            conflicts: pr.mergeable === null ? null : !pr.mergeable,
            createdAt: new Date("2026-12-01T00:00:00Z"),
          }
        })
      return ok({ pullRequests, truncated: false, defaultBranch: "main" })
    },
    async readPullFiles(repo, number) {
      record("readPullFiles", repo, number)
      const files = forge.patches.get(`${repo}#${number}`)
      return files === null
        ? fail("UNAVAILABLE", "The forge did not answer.")
        : ok({ files: files ?? [] })
    },
    async readFiles(repo, input) {
      record("readFiles", repo, input)
      if (forge.refuseTexts) {
        return fail("UNAVAILABLE", "The forge did not answer.")
      }
      const at = forge.textsAt.get(input.head)
      if (at) {
        return ok({
          files: Object.entries(at).map(([path, text]) => ({
            path,
            ...text,
            complete: true,
          })),
        })
      }
      const files = [...forge.texts].flatMap(([key, text]) => {
        const path = key.slice(repo.length + 1)
        const asked = [path, path.slice(0, path.lastIndexOf("/"))]
        return key.startsWith(`${repo}:`) &&
          input.paths.some((one) => asked.includes(one))
          ? [
              {
                path,
                before: text?.before ?? null,
                after: text?.after ?? null,
                complete: text !== null,
              },
            ]
          : []
      })
      return ok({ files })
    },
    async findText(repo, text) {
      record("findText", repo, text)
      const places = forge.places.get(text)
      return places === null
        ? fail("RATE_LIMITED", "The forge is rate limiting.")
        : ok({ places: places ?? [] })
    },
    async searchFiles(repo, { branch, texts, skip }) {
      record("searchFiles", repo, branch, texts)
      const found = texts.map((text) => forge.inFiles.get(text) ?? [])
      return texts.some((text) => forge.inFiles.get(text) === null)
        ? fail("TOO_LARGE", "The code is too large to read.")
        : ok({
            found: found.map((rows) => rows.filter(({ path }) => !skip(path))),
            complete: true,
          })
    },
    async commitsSince(repo, base, head) {
      record("commitsSince", repo, base, head)
      const commits = forge.commits.get(`${repo}:${base}...${head}`)
      const at = headOf(repo, base)
      if (at === head || forge.contents.get(at)?.includes(head)) {
        return ok({ commits: [] })
      }
      return commits === null
        ? fail("NOT_FOUND", "The forge cannot find that.")
        : ok({
            // Else a session's, which does not always name itself.
            commits: commits ?? [
              {
                sha: head,
                author: "claude",
                committer: "claude",
                verified: true,
                message: "Change",
              },
            ],
          })
    },
    async readLastPush(repo, branch) {
      record("readLastPush", repo, branch)
      const by = forge.pushers.get(`${repo}:${branch}`)
      const at = forge.pushedAt.get(`${repo}:${branch}`)
      return ok({
        push:
          by || at
            ? {
                sha: headOf(repo, branch),
                by: by ?? null,
                at: at ?? new Date(0),
              }
            : null,
      })
    },
    async readPullStanding(repo, number) {
      record("readPullStanding", repo, number)
      const pull = forge.openPulls.get(`${repo}#${number}`)
      if (!pull) return fail("NOT_FOUND", "No such pull request.")
      return ok({ byTeam: !pull.outsider, reopened: pull.reopened ?? false })
    },
    async readCheckHistory(repo, input) {
      record("readCheckHistory", repo, input)
      return forge.history
        ? ok(forge.history)
        : fail("UNAVAILABLE", "The forge did not answer.")
    },
    async readBranchRuns(repo, input) {
      record("readBranchRuns", repo, input)
      const names = [...new Set(["main", input.second ?? "main"])]
      return ok({
        branches: names.map((name) => ({
          name,
          runs: forge.branchRuns.get(`${repo}:${name}`) ?? [],
        })),
        again: [],
        missing: [],
      })
    },
    async describeFailure(repo, suiteId, check) {
      record("describeFailure", repo, suiteId, check)
      return ok(forge.failures.get(suiteId) ?? { step: null, output: null })
    },
    async findPullRequest(repo, headBranch, base) {
      record("findPullRequest", repo, headBranch, base)
      return ok({
        pullRequest:
          forge.pullRequests.find(
            (pr) =>
              pr.repo === repo &&
              pr.head === headBranch &&
              (!base || pr.base === base),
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
      const inside = forge.contents.get(ref)
      const runs =
        (inside && forge.checksOn?.(inside, ref)) ??
        forge.checks.get(ref) ??
        forge.checks.get(branchOf(ref)) ??
        []
      const state = runs.some((run) => run.state === "failed")
        ? "failed"
        : runs.some((run) => run.state === "pending")
          ? "pending"
          : "passed"
      return ok({ state, runs })
    },
    async getPullRequest(repo, number) {
      record("getPullRequest", repo, number)
      const open = forge.openPulls.get(`${repo}#${number}`)
      const made = forge.pullRequests.find(
        (row) => row.repo === repo && row.number === number,
      )
      if (!open && !made) return fail("NOT_FOUND", "No such pull request.")
      const head = open?.head ?? made!.head
      return ok({
        pullRequest: {
          state: open?.state ?? made!.state,
          merged: open?.merged ?? made!.merged,
          ...(open?.mergedAt ? { mergedAt: open.mergedAt } : {}),
          ...(open?.mergeCommit ? { mergeCommit: open.mergeCommit } : {}),
          draft: open?.draft ?? false,
          title: open?.title ?? made!.title,
          body: open?.body ?? "",
          author: open?.author ?? "kaido",
          head,
          headSha: open?.headSha ?? headOf(repo, head),
          base: open?.base ?? made!.base,
          ownBranch: open?.ownBranch ?? true,
          mergeable: open ? open.mergeable : true,
          blocked: open?.blocked ?? false,
          createdAt: new Date("2026-12-01T00:00:00Z"),
          updatedAt: open?.updatedAt,
        },
      })
    },
    async advanceBranch(repo, branch, sha, options) {
      record("advanceBranch", repo, branch, sha)
      if (options?.workflows && !forge.workflows && forge.guardsBranches) {
        return fail<RefusalCode>("NO_WORKFLOWS", "The forge said no.")
      }
      if (forge.refuseAdvance) return fail("INVALID", "Not a fast forward.")
      const inside = forge.contents.get(sha)
      if (inside) {
        if (!inside.includes(headOf(repo, branch))) {
          return fail("INVALID", "Not a fast forward.")
        }
        // The forge sees by itself that these are merged.
        for (const [key, pull] of forge.openPulls) {
          if (key.startsWith(`${repo}#`) && pull.base === branch) {
            if (!inside.includes(headOf(repo, pull.head))) continue
            pull.merged = true
            pull.state = "closed"
          }
        }
        for (const pull of forge.pullRequests) {
          if (pull.repo !== repo || pull.base !== branch) continue
          if (!inside.includes(headOf(repo, pull.head))) continue
          pull.merged = true
          pull.state = "closed"
        }
      }
      forge.heads.set(`${repo}:${branch}`, sha)
      return ok()
    },
    async mergeBranch(repo, input, options) {
      record("mergeBranch", repo, input)
      if (forge.guardsBranches && !(options?.workflows && forge.workflows)) {
        return fail<RefusalCode>(
          options?.workflows ? "NO_WORKFLOWS" : "FORBIDDEN",
          "The forge said no.",
        )
      }
      if (forge.clash === input.from)
        return fail("CONFLICT", "The branches clash.")
      const inside = forge.contents.get(headOf(repo, input.into))
      if (inside) {
        const other = forge.clashing.find((pair) => pair.includes(input.from))
        if (other?.some((sha) => sha !== input.from && inside.includes(sha))) {
          return fail("CONFLICT", "The branches clash.")
        }
        const made = `made:${++id}`
        forge.contents.set(made, [
          ...inside,
          input.from,
          ...(forge.contents.get(input.from) ?? []),
          made,
        ])
        forge.heads.set(`${repo}:${input.into}`, made)
        return ok({ sha: made })
      }
      const sha = `merged:${input.into}`
      forge.heads.set(`${repo}:${input.into}`, sha)
      return ok({ sha })
    },
    async createBranch(repo, name, sha, options) {
      record("createBranch", repo, name, sha)
      if (forge.branches.has(`${repo}:${name}`)) {
        return fail("INVALID", "It exists.")
      }
      const inside = forge.contents.get(sha) ?? [sha]
      const at = options ? `made:${++id}` : sha
      forge.contents.set(at, options ? [...inside, at] : inside)
      forge.branches.add(`${repo}:${name}`)
      forge.heads.set(`${repo}:${name}`, at)
      return ok({ sha: at })
    },
    async createFirstCommit(repo, file) {
      record("createFirstCommit", repo, file)
      if (forge.branches.has(`${repo}:main`)) {
        return fail("INVALID", "It exists.")
      }
      forge.branches.add(`${repo}:main`)
      return ok({ sha: headOf(repo, "main") })
    },
    async pushEmpty(repo, branch, sha, message) {
      record("pushEmpty", repo, branch, sha, message)
      if (forge.refuseAdvance || headOf(repo, branch) !== sha) {
        return fail("INVALID", "Not a fast forward.")
      }
      const at = `empty:${++id}`
      forge.heads.set(`${repo}:${branch}`, at)
      return ok({ sha: at })
    },
    async listBranches(repo) {
      record("listBranches", repo)
      const names = [...forge.branches]
        .filter((key) => key.startsWith(`${repo}:`))
        .map((key) => key.slice(repo.length + 1))
      return ok({
        branches: names.map((name) => ({
          name,
          sha: headOf(repo, name),
          headline: "Change",
          committedAt: new Date("2026-12-01T00:00:00Z"),
          inPull: false,
          ...forge.branchFacts.get(`${repo}:${name}`),
        })),
        truncated: false,
      })
    },
    async readBranchUse(repo, name) {
      record("readBranchUse", repo, name)
      if (!forge.branches.has(`${repo}:${name}`)) return ok({ use: null })
      const pulls = [
        ...forge.pullRequests.filter((pull) => pull.repo === repo),
        ...[...forge.openPulls]
          .filter(([key]) => key.startsWith(`${repo}#`))
          .map(([, pull]) => pull),
      ]
      return ok({
        use: {
          sha: headOf(repo, name),
          isDefault: name === "main",
          isProtected: forge.protectedBranches.has(`${repo}:${name}`),
          openPull: pulls.some(
            (pull) =>
              pull.state === "open" &&
              (pull.head === name || pull.base === name),
          ),
        },
      })
    },
    async deleteBranch(repo, name) {
      record("deleteBranch", repo, name)
      if (forge.refuseDelete) return fail("UNAVAILABLE", "The forge said no.")
      forge.branches.delete(`${repo}:${name}`)
      forge.heads.delete(`${repo}:${name}`)
      return ok()
    },
    async closePullRequest(repo, number) {
      record("closePullRequest", repo, number)
      const pull =
        forge.openPulls.get(`${repo}#${number}`) ??
        forge.pullRequests.find(
          (row) => row.repo === repo && row.number === number,
        )
      if (!pull) return fail("NOT_FOUND", "No such pull request.")
      pull.state = "closed"
      return ok()
    },
    async mergePullRequest(repo, number, headSha, options) {
      record("mergePullRequest", repo, number, headSha, options)
      if (options?.workflows && !forge.workflows) {
        return fail<RefusalCode>("NO_WORKFLOWS", "The forge said no.")
      }
      if (forge.refuseMerge) {
        const { code = "CONFLICT", said = null } = forge.refusal ?? {}
        return fail<RefusalCode>(code, "The forge said no.", { said })
      }
      const open = forge.openPulls.get(`${repo}#${number}`)
      if (open) {
        if (headOf(repo, open.head) !== headSha) {
          return fail("CONFLICT", "The branch moved.")
        }
        open.merged = true
        open.state = "closed"
        return ok({ sha: "merged123" })
      }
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
