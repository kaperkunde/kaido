import { ok } from "@kaperkunde/next-kit"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { signBody } from "@/lib/core/security/hmac"

import type { ForgeClient } from "../http"
import { KAIDO_MARKER } from "../marker"
import { fakeServer, type FakeReply, type FakeRequest } from "../test-server"
import { githubAdapter } from "./adapter"

const TOKEN = "ghs_supersecrettoken"

const issue = (number: number, extra: object = {}) => ({
  number,
  title: `Issue ${number}`,
  body: "Broken",
  state: "open",
  html_url: `https://github.com/acme/web/issues/${number}`,
  user: { login: "sam", type: "User" },
  labels: [{ name: "bug" }],
  created_at: "2026-12-01T10:00:00Z",
  updated_at: "2026-12-02T10:00:00Z",
  ...extra,
})

const pull = {
  number: 7,
  html_url: "https://github.com/acme/web/pull/7",
  state: "open",
  head: { ref: "kaido/fix" },
  base: { ref: "main" },
}

type Route = (request: FakeRequest, base: string) => FakeReply

describe("the GitHub adapter", () => {
  let server: Awaited<ReturnType<typeof fakeServer>>
  let route: Route = () => ({})
  beforeAll(async () => {
    server = await fakeServer((request, base) => route(request, base))
  })
  afterAll(() => server.close())
  beforeEach(() => {
    server.requests.length = 0
  })

  const adapter = (grants = false) => {
    const client: ForgeClient = {
      name: "GitHub",
      base: server.base,
      userGiven: false,
      authorization: async () => ok({ value: `Bearer ${TOKEN}` }),
    }
    const wide = async () => ok({ value: "Bearer ghs_wide" })
    return githubAdapter({
      client,
      withWorkflows: async () =>
        ok({ client: grants ? { ...client, authorization: wide } : null }),
      readGrant: async () =>
        ok({ workflows: grants, appPage: null, installationPage: null }),
      missing: async () => ok({ missing: ["checks"] }),
    })
  }

  it("lists the installation's repositories over pages", async () => {
    const repository = (name: string, extra: object = {}) => ({
      full_name: `acme/${name}`,
      private: false,
      archived: false,
      ...extra,
    })
    route = (request, base) =>
      request.url.includes("&page=2")
        ? { body: { repositories: [repository("old", { archived: true })] } }
        : {
            body: {
              repositories: [
                repository("web", { private: true, description: "The site" }),
              ],
            },
            headers: {
              link: `<${base}/installation/repositories?per_page=100&page=2>; rel="next"`,
            },
          }
    expect(await adapter().listRepositories()).toEqual({
      ok: true,
      truncated: false,
      repositories: [
        {
          fullName: "acme/web",
          private: true,
          archived: false,
          description: "The site",
        },
        { fullName: "acme/old", private: false, archived: true },
      ],
    })
    expect(server.requests[0]?.url).toBe(
      "/installation/repositories?per_page=100",
    )
  })

  it("says when the installation's list was cut off", async () => {
    route = (_request, base) => ({
      body: { repositories: [] },
      headers: {
        link: `<${base}/installation/repositories?per_page=100&page=2>; rel="next"`,
      },
    })
    expect(await adapter().listRepositories()).toMatchObject({
      truncated: true,
    })
    expect(server.requests).toHaveLength(20)
  })

  it("verifies access, with the permissions that are missing", async () => {
    route = () => ({ body: { default_branch: "trunk" } })
    expect(await adapter().verifyAccess("acme/web")).toEqual({
      ok: true,
      defaultBranch: "trunk",
      missing: ["checks"],
    })
    expect(server.requests[0]?.url).toBe("/repos/acme/web")
    expect(server.requests[0]?.headers.authorization).toBe(`Bearer ${TOKEN}`)
  })

  it("lists issues over pages, without pull requests", async () => {
    route = (request, base) =>
      request.url.includes("page=2")
        ? { body: [issue(3, { user: { login: "ci[bot]", type: "Bot" } })] }
        : {
            body: [issue(1), issue(2, { pull_request: {} })],
            headers: {
              link: `<${base}/repos/acme/web/issues?page=2>; rel="next"`,
            },
          }
    const result = await adapter().listIssues(
      "acme/web",
      new Date("2026-12-01T00:00:00Z"),
    )
    expect(result).toMatchObject({
      ok: true,
      issues: [
        { number: 1, author: "sam", isBot: false, labels: ["bug"] },
        { number: 3, isBot: true },
      ],
    })
    expect(server.requests[0]?.url).toContain("since=2026-12-01T00%3A00")
  })

  it("lists every page of the open issues, without pull requests", async () => {
    route = (request, base) =>
      request.url.includes("page=2")
        ? { body: [issue(3), issue(4, { pull_request: {} })] }
        : {
            body: [issue(1), issue(2, { pull_request: {} })],
            headers: {
              link: `<${base}/repos/acme/web/issues?page=2>; rel="next"`,
            },
          }
    expect(
      await adapter().listIssues("acme/web", undefined, "open"),
    ).toMatchObject({
      ok: true,
      truncated: false,
      issues: [{ number: 1 }, { number: 3 }],
    })
    expect(server.requests[0]?.url).toContain("state=open")
    expect(server.requests[0]?.url).not.toContain("since")
    expect(server.requests).toHaveLength(2)
  })

  it("does not follow a next page on another host", async () => {
    route = () => ({
      body: [issue(1)],
      headers: { link: `<https://elsewhere.example/x>; rel="next"` },
    })
    expect(await adapter().listIssues("acme/web")).toMatchObject({ ok: true })
    expect(server.requests).toHaveLength(1)
  })

  it("creates, comments on, labels and closes, marking what it writes", async () => {
    route = (request) =>
      request.url.endsWith("/comments")
        ? { status: 201, body: { id: 55, created_at: "2026-12-01T00:00:00Z" } }
        : { status: 201, body: issue(9) }
    const forge = adapter()
    expect(
      await forge.createIssue("acme/web", { title: "T", body: "B" }),
    ).toMatchObject({ ok: true, issue: { number: 9 } })
    expect(await forge.commentOnIssue("acme/web", 9, "Hello")).toEqual({
      ok: true,
      commentId: "55",
    })
    expect(await forge.closeIssue("acme/web", 9)).toEqual({ ok: true })
    expect(await forge.addLabels("acme/web", 9, ["kaido"])).toEqual({
      ok: true,
    })
    const [created, commented, closed, labelled] = server.requests
    expect(created?.body).toEqual({
      title: "T",
      body: `B\n\n${KAIDO_MARKER}`,
    })
    expect(commented?.body).toEqual({ body: `Hello\n\n${KAIDO_MARKER}` })
    expect(closed).toMatchObject({
      method: "PATCH",
      body: { state: "closed" },
    })
    expect(labelled?.url).toBe("/repos/acme/web/issues/9/labels")
  })

  it("tells a missing branch from a missing repository", async () => {
    route = (request) =>
      request.url.includes("/branches/")
        ? { status: 404 }
        : { body: { default_branch: "main" } }
    expect(await adapter().getBranch("acme/web", "kaido/x")).toEqual({
      ok: true,
      branch: null,
    })
    route = () => ({ status: 404 })
    expect(await adapter().getBranch("acme/web", "x")).toMatchObject({
      ok: false,
      code: "NOT_FOUND",
    })
    route = () => ({ body: { name: "x", commit: { sha: "abc" } } })
    expect(await adapter().getBranch("acme/web", "x")).toEqual({
      ok: true,
      branch: { name: "x", sha: "abc" },
    })
  })

  it("makes the first commit of an empty repository", async () => {
    route = () => ({ status: 201, body: { commit: { sha: "abc" } } })
    expect(
      await adapter().createFirstCommit("acme/web", {
        path: "README.md",
        text: "# web\n",
        message: "Add a README",
      }),
    ).toEqual({ ok: true, sha: "abc" })
    expect(server.requests.at(-1)).toMatchObject({
      method: "PUT",
      url: "/repos/acme/web/contents/README.md",
    })
    expect(server.requests.at(-1)!.body).toEqual({
      message: "Add a README",
      content: "IyB3ZWIK",
    })
  })

  it("tells who made the commits of a branch, and only all of them", async () => {
    const commit = (sha: string, login: string | null, verified: boolean) => ({
      sha,
      author: login && { login },
      committer: login && { login },
      commit: {
        message: "Fix it",
        ...(login ? { committer: { date: "2026-12-20T10:00:00Z" } } : {}),
        verification: { verified, reason: verified ? "valid" : "unsigned" },
      },
    })
    let more = false
    route = (request, base) => ({
      body: {
        commits: [commit("a", "claude", true), commit("b", null, false)],
      },
      ...(more
        ? { headers: { link: `<${base}${request.url}>; rel="next"` } }
        : {}),
    })
    const read = () => adapter().commitsSince("acme/web", "main", "kaido/x")
    expect(await read()).toEqual({
      ok: true,
      commits: [
        {
          sha: "a",
          author: "claude",
          committer: "claude",
          verified: true,
          message: "Fix it",
          at: new Date("2026-12-20T10:00:00Z"),
        },
        {
          sha: "b",
          author: null,
          committer: null,
          verified: false,
          unsigned: true,
          message: "Fix it",
        },
      ],
    })
    more = true
    expect(await read()).toMatchObject({ ok: false, code: "TOO_LARGE" })
  })

  it("tells who pushed to a branch last, and when", async () => {
    const timestamp = "2026-12-20T10:00:00Z"
    route = () => ({
      body: [{ after: "abc", timestamp, actor: { login: "renovate[bot]" } }],
    })
    const read = () => adapter().readLastPush("acme/web", "renovate/ws-8.x")
    expect(await read()).toEqual({
      ok: true,
      push: { sha: "abc", by: "renovate[bot]", at: new Date(timestamp) },
    })
    expect(server.requests[0]?.url).toBe(
      "/repos/acme/web/activity?ref=refs%2Fheads%2Frenovate%2Fws-8.x&direction=desc&per_page=1",
    )
    route = () => ({ body: [{ after: "abc", timestamp, actor: null }] })
    expect(await read()).toEqual({
      ok: true,
      push: { sha: "abc", by: null, at: new Date(timestamp) },
    })
    route = () => ({ body: [] })
    expect(await read()).toEqual({ ok: true, push: null })
  })

  it("compares branches, counting both paths of a rename", async () => {
    route = () => ({
      body: {
        files: [
          {
            filename: "b.ts",
            previous_filename: ".github/a.yml",
            patch: "@@ -1 +1 @@\n-a\n+b",
            additions: 2,
            deletions: 1,
          },
        ],
      },
    })
    expect(await adapter().compare("acme/web", "main", "kaido/x")).toEqual({
      ok: true,
      files: [".github/a.yml", "b.ts"],
      additions: 2,
      deletions: 1,
      changes: [
        {
          path: "b.ts",
          from: ".github/a.yml",
          patch: "@@ -1 +1 @@\n-a\n+b",
        },
      ],
    })
    expect(server.requests[0]?.url).toBe(
      "/repos/acme/web/compare/main...kaido/x",
    )
    const file = { filename: "f", additions: 0, deletions: 0 }
    route = () => ({ body: { files: Array.from({ length: 300 }, () => file) } })
    expect(await adapter().compare("acme/web", "main", "big")).toMatchObject({
      ok: false,
      code: "TOO_LARGE",
    })
  })

  it("finds, opens and merges pull requests", async () => {
    route = (request) => {
      if (request.method === "PUT") return { body: { sha: "m1" } }
      if (request.url.endsWith("/labels")) return { status: 403 }
      if (request.method === "POST") return { status: 201, body: pull }
      return { body: [pull] }
    }
    const forge = adapter()
    expect(await forge.findPullRequest("acme/web", "kaido/fix")).toMatchObject({
      pullRequest: { number: 7, merged: false },
    })
    expect(server.requests[0]?.url).toContain("head=acme%3Akaido%2Ffix")
    expect(server.requests[0]?.url).not.toContain("base=")
    await forge.findPullRequest("acme/web", "kaido/fix", "dev")
    expect(server.requests[1]?.url).toContain("&base=dev")
    // A label that fails does not undo the pull request.
    expect(
      await forge.openPullRequest("acme/web", {
        head: "kaido/fix",
        base: "main",
        title: "Fix",
        body: "",
        labels: ["kaido"],
      }),
    ).toMatchObject({ ok: true, pullRequest: { number: 7 } })
    expect(await forge.mergePullRequest("acme/web", 7, "abc123")).toEqual({
      ok: true,
      sha: "m1",
    })
    // The merge names the commit that was checked.
    expect(server.requests.at(-1)?.body).toEqual({ sha: "abc123" })
  })

  it("reads one pull request, and only moves a branch forward", async () => {
    route = (request) =>
      request.method === "PATCH"
        ? { body: {} }
        : {
            body: {
              state: "open",
              title: "Bump",
              user: { login: "renovate[bot]" },
              head: {
                ref: "renovate/x",
                sha: "abc",
                repo: { full_name: "someone/web" },
              },
              base: { ref: "main" },
              mergeable: null,
              mergeable_state: "blocked",
            },
          }
    const forge = adapter()
    expect(await forge.getPullRequest("acme/web", 7)).toMatchObject({
      pullRequest: {
        headSha: "abc",
        ownBranch: false,
        mergeable: null,
        blocked: true,
      },
    })
    await forge.advanceBranch("acme/web", "renovate/x", "def")
    expect(server.requests[1]).toMatchObject({
      method: "PATCH",
      url: "/repos/acme/web/git/refs/heads/renovate/x",
      body: { sha: "def", force: false },
    })
  })

  it("names the commit of a merge, not the trial one of an open one", async () => {
    let merged = true
    route = () => ({
      body: {
        state: merged ? "closed" : "open",
        merged,
        merged_at: merged ? "2026-12-01T00:00:00Z" : null,
        merge_commit_sha: "c0ffee1",
        title: "Fix",
        user: null,
        head: { ref: "claude/x", sha: "abc", repo: null },
        base: { ref: "main" },
        created_at: "2026-12-01T00:00:00Z",
        updated_at: "2026-12-01T00:00:00Z",
      },
    })
    const read = async () => {
      const found = await adapter().getPullRequest("acme/web", 7)
      return found.ok && found.pullRequest.mergeCommit
    }
    expect(await read()).toBe("c0ffee1")
    merged = false
    expect(await read()).toBeUndefined()
  })

  it("merges one branch into another, and says when they clash", async () => {
    const merge = () =>
      adapter().mergeBranch("acme/web", { into: "claude/x", from: "main" })
    route = () => ({ status: 201, body: { sha: "m2" } })
    expect(await merge()).toEqual({ ok: true, sha: "m2" })
    expect(server.requests[0]).toMatchObject({
      method: "POST",
      url: "/repos/acme/web/merges",
      body: { base: "claude/x", head: "main" },
    })
    route = () => ({ status: 409, body: { message: "Merge conflict" } })
    expect(await merge()).toMatchObject({ ok: false, code: "CONFLICT" })
  })

  it("merges with a message, and says when there was nothing to merge", async () => {
    route = () => ({ status: 204 })
    expect(
      await adapter().mergeBranch("acme/web", {
        into: "kaido-build/main",
        from: "abc",
        message: "Merge #7",
      }),
    ).toEqual({ ok: true, sha: null })
    expect(server.requests[0]?.body).toEqual({
      base: "kaido-build/main",
      head: "abc",
      commit_message: "Merge #7",
    })
  })

  it("makes a branch at a commit, or at an empty one on top of it", async () => {
    route = (request) => ({
      status: request.method === "GET" ? 200 : 201,
      body: request.method === "GET" ? { tree: { sha: "t1" } } : { sha: "e1" },
    })
    expect(
      await adapter().createBranch("acme/web", "kaido-build/main", "abc"),
    ).toEqual({ ok: true, sha: "abc" })
    expect(server.requests).toMatchObject([
      {
        method: "POST",
        url: "/repos/acme/web/git/refs",
        body: { ref: "refs/heads/kaido-build/main", sha: "abc" },
      },
    ])
    server.requests.length = 0
    expect(
      await adapter().createBranch("acme/web", "kaido-batch/main", "abc", {
        empty: "Try it",
      }),
    ).toEqual({ ok: true, sha: "e1" })
    expect(server.requests).toMatchObject([
      { method: "GET", url: "/repos/acme/web/git/commits/abc" },
      {
        method: "POST",
        url: "/repos/acme/web/git/commits",
        body: { message: "Try it", tree: "t1", parents: ["abc"] },
      },
      {
        method: "POST",
        url: "/repos/acme/web/git/refs",
        body: { ref: "refs/heads/kaido-batch/main", sha: "e1" },
      },
    ])
  })

  it("removes a branch, also one that is not there", async () => {
    const remove = () => adapter().deleteBranch("acme/web", "kaido-batch/main")
    route = () => ({ status: 204 })
    expect(await remove()).toEqual({ ok: true })
    expect(server.requests).toMatchObject([
      {
        method: "DELETE",
        url: "/repos/acme/web/git/refs/heads/kaido-batch/main",
      },
    ])
    const invalid = { status: 422, body: { message: "Reference not there" } }
    route = ({ method }) => (method === "GET" ? { status: 404 } : invalid)
    expect(await remove()).toEqual({ ok: true })
    route = ({ method }) =>
      method === "GET" ? { body: { object: { sha: "abc" } } } : invalid
    expect(await remove()).toMatchObject({ ok: false, code: "INVALID" })
  })

  it("tells a check that was skipped or cancelled from the others", async () => {
    route = (request) => ({
      body: request.url.includes("/check-runs")
        ? {
            check_runs: ["success", "skipped", "cancelled"].map(
              (conclusion) => ({
                name: conclusion,
                status: "completed",
                conclusion,
                html_url: null,
              }),
            ),
          }
        : { statuses: [] },
    })
    const read = await adapter().getChecks("acme/web", "abc")
    expect(
      read.ok &&
        read.runs.map((run) => [run.state, run.skipped, run.cancelled]),
    ).toEqual([
      ["passed", undefined, undefined],
      ["passed", true, undefined],
      ["failed", undefined, true],
    ])
  })

  describe("a cancelled check", () => {
    const cancelled = (name: string, id: string) => ({
      name,
      node_id: id,
      status: "completed",
      conclusion: "cancelled",
      html_url: null,
    })
    const checks = async (rows: object[], graphql: FakeReply) => {
      route = (request) =>
        request.url.includes("/graphql")
          ? graphql
          : {
              body: request.url.includes("/check-runs")
                ? { check_runs: rows }
                : { statuses: [] },
            }
      return adapter().getChecks("acme/web", "abc")
    }
    const notes = (id: string, ...messages: string[]) => ({
      id,
      annotations: { nodes: messages.map((message) => ({ message })) },
    })

    it("is still to run, unless it ran into its own time limit", async () => {
      const read = await checks(
        [
          cancelled("queued", "a"),
          cancelled("half", "b"),
          cancelled("slow", "c"),
        ],
        {
          body: {
            data: {
              nodes: [
                notes("a"),
                notes("b", "The operation was canceled."),
                notes(
                  "c",
                  "The job has exceeded the maximum execution time of 1h0m0s",
                ),
              ],
            },
          },
        },
      )
      expect(
        read.ok && read.runs.map((run) => [run.state, run.stopped]),
      ).toEqual([
        ["pending", true],
        ["pending", true],
        ["failed", undefined],
      ])
    })

    it("does not count beside a newer one of the same name", async () => {
      const read = await checks(
        [
          cancelled("e2e", "a"),
          { ...cancelled("e2e", "b"), conclusion: "success" },
        ],
        { body: { data: { nodes: [notes("a")] } } },
      )
      expect(read).toMatchObject({ ok: true, state: "passed" })
      expect(read.ok && read.runs).toHaveLength(1)
    })

    it("still counts beside one of the same name that was skipped", async () => {
      const read = await checks(
        [
          cancelled("e2e", "a"),
          { ...cancelled("e2e", "b"), conclusion: "skipped" },
        ],
        { body: { data: { nodes: [notes("a")] } } },
      )
      expect(read).toMatchObject({ ok: true, state: "pending" })
      expect(read.ok && read.runs).toMatchObject([
        { state: "pending", stopped: true },
        { state: "passed", skipped: true },
      ])
    })

    it("is a failure where GitHub may not tell, and is asked for again where it does not answer", async () => {
      const rows = [cancelled("e2e", "a")]
      expect(await checks(rows, { status: 403 })).toMatchObject({
        state: "failed",
      })
      expect(await checks(rows, { status: 502 })).toMatchObject({
        ok: false,
        code: "UNAVAILABLE",
      })
      const limited = { body: { errors: [{ type: "RATE_LIMITED" }] } }
      expect(await checks(rows, limited)).toMatchObject({
        ok: false,
        code: "RATE_LIMITED",
      })
    })
  })

  it("puts a commit without changes on a branch, never by force", async () => {
    route = ({ method }) => ({
      body: method === "GET" ? { tree: { sha: "tree" } } : { sha: "new" },
    })
    expect(
      await adapter().pushEmpty("acme/web", "topic", "abc", "Again"),
    ).toEqual({ ok: true, sha: "new" })
    expect(server.requests.slice(1)).toMatchObject([
      { method: "POST", body: { tree: "tree", parents: ["abc"] } },
      {
        method: "PATCH",
        url: "/repos/acme/web/git/refs/heads/topic",
        body: { sha: "new", force: false },
      },
    ])
  })

  it("merges by the first method the repository allows, squash first", async () => {
    for (const [allowed, method] of [
      [{ allow_squash_merge: true }, "squash"],
      [{ allow_squash_merge: false, allow_merge_commit: true }, "merge"],
      [{ allow_squash_merge: false, allow_merge_commit: false }, "rebase"],
    ] as const) {
      server.requests.length = 0
      route = (request) => ({
        body: request.method === "GET" ? allowed : { sha: "merged" },
      })
      await adapter().mergePullRequest("acme/web", 7, "abc", {
        squashFirst: true,
      })
      expect(server.requests[1]?.body).toEqual({
        sha: "abc",
        merge_method: method,
      })
    }
  })

  describe("a change of workflow files", () => {
    const refuse = (status: number, message: string) => () => ({
      status,
      body: { message },
    })
    const merge = (grants: boolean, workflows = true) =>
      adapter(grants).mergePullRequest("acme/web", 7, "abc", {
        squashFirst: false,
        workflows,
      })
    const signedWith = () =>
      server.requests.map(({ headers }) => headers.authorization)
    beforeEach(() => {
      server.requests.length = 0
    })

    it("uses the wider sign-in for that merge only", async () => {
      route = () => ({ body: { sha: "m1" } })
      expect(await merge(true)).toEqual({ ok: true, sha: "m1" })
      await merge(true, false)
      expect(signedWith()).toEqual(["Bearer ghs_wide", `Bearer ${TOKEN}`])
    })

    it("tells a missing permission from another refusal", async () => {
      route = refuse(403, "Resource not accessible by integration")
      expect(await merge(false)).toMatchObject({ code: "NO_WORKFLOWS" })
      expect(await merge(true)).toMatchObject({ code: "FORBIDDEN" })
      expect(await merge(false, false)).toMatchObject({ code: "FORBIDDEN" })
      const rule = "At least 1 approving review is required."
      route = refuse(405, rule)
      expect(await merge(false)).toMatchObject({ code: "RULE", said: rule })
      route = refuse(405, "Base branch was modified. Try the merge again.")
      expect(await merge(false)).not.toMatchObject({ code: "RULE" })
    })

    it("keeps secrets out of the forge's words", async () => {
      const token = `ghs_${"a".repeat(36)}`
      route = refuse(405, `No.\nUse ${token} ${"long ".repeat(200)}`)
      const refused = await merge(true)
      const said = refused.ok ? null : refused.said
      expect(said).toMatch(/^No\. Use /)
      expect(said).not.toContain(token)
      expect(said!.length).toBeLessThan(600)
    })

    it("moves a branch with it only where GitHub wants it", async () => {
      const move = (grants: boolean) =>
        adapter(grants).advanceBranch("acme/web", "topic", "def", {
          workflows: true,
        })
      route = () => ({ body: {} })
      expect(await move(true)).toEqual({ ok: true })
      expect(signedWith()).toEqual([`Bearer ${TOKEN}`])
      route = ({ headers }) =>
        headers.authorization === "Bearer ghs_wide"
          ? { body: {} }
          : { status: 403, body: { message: "Resource not accessible" } }
      expect(await move(true)).toEqual({ ok: true })
      expect(await move(false)).toMatchObject({ code: "NO_WORKFLOWS" })
    })
  })

  it("closes a pull request, and leaves its branch", async () => {
    server.requests.length = 0
    route = () => ({ body: {} })
    expect(await adapter().closePullRequest("acme/web", 7)).toEqual({
      ok: true,
    })
    expect(server.requests).toMatchObject([
      {
        method: "PATCH",
        url: "/repos/acme/web/pulls/7",
        body: { state: "closed" },
      },
    ])
  })

  it("looks an account up by login", async () => {
    route = () => ({
      body: {
        id: 42,
        login: "Sam",
        type: "User",
        avatar_url: "https://avatars.example/42",
        created_at: "2020-01-02T00:00:00Z",
      },
    })
    expect(await adapter().findUser("sam")).toEqual({
      ok: true,
      account: {
        id: "42",
        login: "Sam",
        type: "User",
        avatarUrl: "https://avatars.example/42",
        createdAt: new Date("2020-01-02T00:00:00Z"),
      },
    })
    expect(server.requests[0]?.url).toBe("/users/sam")
    route = () => ({ status: 404 })
    expect(await adapter().findUser("nobody")).toEqual({
      ok: true,
      account: null,
    })
  })

  it("reads check runs and statuses as one state", async () => {
    const answer =
      (conclusion: string | null, status: string): Route =>
      (request) =>
        request.url.includes("/check-runs")
          ? {
              body: {
                check_runs: [
                  {
                    name: "ci",
                    node_id: "CR_1",
                    status: conclusion ? "completed" : "in_progress",
                    conclusion,
                    html_url: null,
                  },
                ],
              },
            }
          : {
              body: {
                statuses: [
                  { context: "legacy", state: status, target_url: null },
                ],
              },
            }
    for (const [conclusion, status, state] of [
      ["success", "success", "passed"],
      [null, "success", "pending"],
      ["success", "pending", "pending"],
      ["timed_out", "pending", "failed"],
      ["skipped", "error", "failed"],
    ] as const) {
      route = answer(conclusion, status)
      expect(await adapter().getChecks("acme/web", "abc")).toMatchObject({
        state,
        runs: [
          { name: "ci", suiteId: "CR_1" },
          { name: "legacy", suiteId: null },
        ],
      })
    }
  })

  it("tells a check that waits for a machine from one that runs", async () => {
    for (const [status, queued] of [
      ["queued", true],
      ["pending", true],
      ["in_progress", undefined],
      // For a person's approval, not for a machine.
      ["waiting", undefined],
    ] as const) {
      route = (request) => ({
        body: request.url.includes("/check-runs")
          ? {
              check_runs: [
                { name: "e2e", status, conclusion: null, html_url: null },
              ],
            }
          : { statuses: [] },
      })
      const read = await adapter().getChecks("acme/web", "abc")
      expect(read.ok && read.runs).toMatchObject([{ state: "pending" }])
      expect(read.ok && read.runs[0]?.queued).toBe(queued)
    }
  })

  it("says when a check started and finished, but not of one in the queue", async () => {
    const [from, to] = ["2026-12-28T10:00:00Z", "2026-12-28T10:20:00Z"]
    const run = (status: string, completed_at: string | null) => ({
      name: status,
      status,
      conclusion: completed_at && "success",
      html_url: null,
      started_at: from,
      completed_at,
    })
    const legacy = (state: string) => ({
      context: state,
      state,
      target_url: null,
      created_at: from,
    })
    route = (request) => ({
      body: request.url.includes("/check-runs")
        ? {
            check_runs: [
              run("queued", null),
              run("in_progress", null),
              run("completed", to),
            ],
          }
        : { statuses: [legacy("pending"), legacy("success")] },
    })
    const read = await adapter().getChecks("acme/web", "abc")
    const times = read.ok
      ? read.runs.map((one) => [one.startedAt, one.finishedAt])
      : []
    expect(times).toEqual([
      [undefined, undefined],
      [new Date(from), undefined],
      [new Date(from), new Date(to)],
      [new Date(from), undefined],
      [undefined, new Date(from)],
    ])
  })

  it("maps failures and never repeats the token or the answer", async () => {
    const cases: [FakeReply, string][] = [
      [{ status: 401 }, "UNAUTHORIZED"],
      [{ status: 403 }, "FORBIDDEN"],
      [
        { status: 403, headers: { "x-ratelimit-remaining": "0" } },
        "RATE_LIMITED",
      ],
      [{ status: 429 }, "RATE_LIMITED"],
      [{ status: 404 }, "NOT_FOUND"],
      [{ status: 409 }, "CONFLICT"],
      [{ status: 422 }, "INVALID"],
      [{ status: 502 }, "UNAVAILABLE"],
    ]
    for (const [reply, code] of cases) {
      route = () => ({ ...reply, body: { message: `leak ${TOKEN}` } })
      const result = await adapter().closeIssue("acme/web", 1)
      expect(result).toMatchObject({ ok: false, code })
      expect(JSON.stringify(result)).not.toContain(TOKEN)
      expect(JSON.stringify(result)).not.toContain("leak")
    }
  })

  it("refuses a name that would climb out of the path", async () => {
    for (const name of ["acme/..", "acme", "a/b/c", "a b/c"]) {
      expect(await adapter().closeIssue(name, 1)).toMatchObject({
        ok: false,
        code: "INVALID",
      })
    }
    expect(server.requests).toHaveLength(0)
  })

  it("verifies webhooks and reads the events it handles", () => {
    const forge = adapter()
    const headers = (event: string) =>
      new Headers({
        "x-github-event": event,
        "x-github-delivery": "d1",
        "x-hub-signature-256": signBody("s", "{}"),
      })
    expect(forge.verifyWebhook(headers("ping"), "{}", "s")).toBe(true)
    expect(forge.verifyWebhook(headers("ping"), "{} ", "s")).toBe(false)
    const repository = { full_name: "acme/web" }
    expect(
      forge.parseWebhook(headers("issues"), {
        action: "opened",
        issue: issue(1),
        repository,
      }),
    ).toMatchObject({ type: "issue", action: "opened", repo: "acme/web" })
    expect(
      forge.parseWebhook(headers("issues"), {
        action: "labeled",
        issue: issue(1),
        repository,
      }),
    ).toBeNull()
    expect(
      forge.parseWebhook(headers("issue_comment"), {
        action: "created",
        issue: issue(1, { pull_request: {} }),
        comment: { id: 1, created_at: "2026-12-01T00:00:00Z" },
        repository,
      }),
    ).toMatchObject({ type: "issue_comment", issueNumber: 1, pull: true })
    expect(
      forge.parseWebhook(headers("pull_request"), {
        action: "closed",
        pull_request: { number: 7, merged: true },
        repository,
      }),
    ).toMatchObject({ type: "pull_request_closed", merged: true })
    expect(forge.parseWebhook(headers("push"), { repository })).toBeNull()
  })
})
