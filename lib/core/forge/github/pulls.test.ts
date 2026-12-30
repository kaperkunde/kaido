import { ok } from "@kaperkunde/next-kit"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import type { ForgeClient } from "../http"
import { fakeServer, type FakeReply, type FakeRequest } from "../test-server"
import { parseGithubEvent } from "./events"
import { githubAdapter } from "./adapter"
import { graphqlUrl, listGithubPulls } from "./pulls"

const node = (number: number, extra: object = {}) => ({
  number,
  title: `Change ${number}`,
  isDraft: false,
  createdAt: "2026-12-01T10:00:00Z",
  baseRefName: "main",
  headRefName: `topic-${number}`,
  headRefOid: `sha-${number}`,
  isCrossRepository: false,
  mergeable: "MERGEABLE",
  author: { login: "sam", __typename: "User" },
  labels: { nodes: [{ name: "bug" }] },
  commits: {
    nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }],
  },
  ...extra,
})

const rollup = (state: string | null) => ({
  commits: {
    nodes: [{ commit: { statusCheckRollup: state ? { state } : null } }],
  },
})

const page = (nodes: object[], next: string | null = null) => ({
  data: {
    repository: {
      defaultBranchRef: { name: "trunk" },
      pullRequests: {
        pageInfo: { hasNextPage: next !== null, endCursor: next },
        nodes,
      },
    },
  },
})

describe("GitHub's open pull requests", () => {
  let server: Awaited<ReturnType<typeof fakeServer>>
  let route: (request: FakeRequest) => FakeReply = () => ({})
  beforeAll(async () => {
    server = await fakeServer((request) => route(request))
  })
  afterAll(() => server.close())
  beforeEach(() => {
    server.requests.length = 0
  })

  const client = (): ForgeClient => ({
    name: "GitHub",
    base: server.base,
    userGiven: false,
    authorization: async () => ok({ value: "Bearer token" }),
  })

  const access = {
    withWorkflows: async () => ok({ client: null }),
    readGrant: async () =>
      ok({ workflows: false, appPage: null, installationPage: null }),
    missing: async () => ok({ missing: [] }),
  }

  it("reads each file's patch, and says where GitHub leaves one out", async () => {
    route = () => ({
      body: [
        { filename: "compose.yml", patch: "@@ -1 +1 @@\n-a\n+b" },
        { filename: "logo.png", previous_filename: "old.png" },
      ],
    })
    const forge = githubAdapter({
      client: client(),
      ...access,
    })
    expect(await forge.readPullFiles("acme/web", 7)).toEqual({
      ok: true,
      files: [
        { path: "compose.yml", patch: "@@ -1 +1 @@\n-a\n+b" },
        { path: "logo.png", patch: null, from: "old.png" },
      ],
    })
    expect(server.requests[0]).toMatchObject({ method: "GET" })
  })

  it("finds where the code has a text, and searches for nothing else", async () => {
    route = () => ({
      body: {
        items: [
          { path: "src/a.ts", text_matches: [{ fragment: 'from "@a/b"' }] },
          { path: "src/b.ts" },
        ],
      },
    })
    const forge = githubAdapter({
      client: client(),
      ...access,
    })
    expect(await forge.findText("acme/web", "@a/b")).toEqual({
      ok: true,
      places: [
        { path: "src/a.ts", lines: 'from "@a/b"' },
        { path: "src/b.ts", lines: "" },
      ],
    })
    expect(decodeURIComponent(JSON.stringify(server.requests[0]))).toContain(
      "repo:acme/web",
    )
    server.requests.length = 0
    expect(await forge.findText("acme/web", 'x" repo:other/one')).toMatchObject(
      { ok: false },
    )
    expect(server.requests).toEqual([])
  })
  const list = () => listGithubPulls(client(), "acme/web")
  const after = (request: FakeRequest) =>
    (request.body as { variables: { after: string | null } }).variables.after

  it("reads every page with one request each", async () => {
    route = (request) => ({
      body: after(request) ? page([node(1)]) : page([node(2)], "next"),
    })
    const result = await list()
    expect(result).toMatchObject({
      ok: true,
      truncated: false,
      defaultBranch: "trunk",
      pullRequests: [{ number: 2 }, { number: 1 }],
    })
    expect(server.requests).toHaveLength(2)
    expect(server.requests[0]).toMatchObject({
      method: "POST",
      url: "/graphql",
    })
  })

  it("says when the list was cut off", async () => {
    route = () => ({ body: page([node(1)], "more") })
    expect(await list()).toMatchObject({ truncated: true })
    expect(server.requests).toHaveLength(10)
  })

  it("reads checks, conflicts, drafts and bots", async () => {
    route = () => ({
      body: page([
        node(1, { ...rollup("FAILURE"), mergeable: "CONFLICTING" }),
        node(2, { ...rollup("PENDING"), mergeable: "UNKNOWN" }),
        node(3, { ...rollup(null), isDraft: true, author: null }),
        node(4, {
          ...rollup("ERROR"),
          author: { login: "renovate", __typename: "Bot" },
          isCrossRepository: true,
        }),
      ]),
    })
    const result = await list()
    expect(result.ok && result.pullRequests).toMatchObject([
      { checks: "failed", conflicts: true },
      { checks: "running", conflicts: null },
      { checks: "none", draft: true, author: "ghost", isBot: false },
      { checks: "failed", isBot: true, ownBranch: false },
    ])
    expect(result.ok && result.pullRequests[0]).toMatchObject({
      title: "Change 1",
      base: "main",
      head: "topic-1",
      labels: ["bug"],
      createdAt: new Date("2026-12-01T10:00:00Z"),
    })
  })

  it("asks for the descriptions of drafts alone", async () => {
    let refuse = false
    route = ({ body }) => {
      if (!JSON.stringify(body).includes("p2:")) {
        return { body: page([node(1), node(2, { isDraft: true })]) }
      }
      return refuse
        ? { status: 500 }
        : {
            body: {
              data: { repository: { p2: { number: 2, body: "Waits." } } },
            },
          }
    }
    const bodies = async () => {
      const result = await list()
      return result.ok && result.pullRequests.map((pull) => pull.body)
    }
    expect(await bodies()).toEqual([undefined, "Waits."])
    // The list is worth more than the reason of one draft.
    refuse = true
    expect(await bodies()).toEqual([undefined, undefined])
  })

  it("names the checks, and knows Renovate's waiting time from a running one", async () => {
    const run = (name: string, conclusion: string | null) => ({
      __typename: "CheckRun",
      name,
      status: conclusion ? "COMPLETED" : "IN_PROGRESS",
      conclusion,
    })
    const age = {
      __typename: "StatusContext",
      context: "renovate/stability-days",
      state: "PENDING",
    }
    const checks = (state: string, nodes: object[], totalCount?: number) => ({
      commits: {
        nodes: [
          {
            commit: {
              statusCheckRollup: {
                state,
                contexts: { totalCount: totalCount ?? nodes.length, nodes },
              },
            },
          },
        ],
      },
    })
    route = () => ({
      body: page([
        node(1, checks("PENDING", [run("test", "SUCCESS"), age])),
        node(2, checks("PENDING", [run("test", null), age])),
        node(3, checks("PENDING", [age], 101)),
        node(4, {
          ...checks("FAILURE", [run("test", "FAILURE"), run("e2e", "SKIPPED")]),
          mergeStateStatus: "BLOCKED",
          reviewDecision: "REVIEW_REQUIRED",
        }),
      ]),
    })
    const result = await list()
    expect(result.ok && result.pullRequests).toMatchObject([
      { checks: "held", ran: ["test", "renovate/stability-days"] },
      { checks: "running", pending: ["test", "renovate/stability-days"] },
      { checks: "running" },
      {
        checks: "failed",
        failed: ["test"],
        pending: [],
        review: "required",
        rules: "blocked",
      },
    ])
    // Not all of them were listed, so nothing is said about which ran.
    expect(result.ok && result.pullRequests[2]).not.toHaveProperty("ran")
  })

  it("tells cancelled checks from failed ones", async () => {
    const run = (name: string, conclusion: string | null) => ({
      __typename: "CheckRun",
      name,
      status: conclusion ? "COMPLETED" : "QUEUED",
      conclusion,
    })
    const checks = (...nodes: object[]) => ({
      commits: {
        nodes: [
          {
            commit: {
              statusCheckRollup: {
                state: "FAILURE",
                contexts: { totalCount: nodes.length, nodes },
              },
            },
          },
        ],
      },
    })
    const cancelled = run("e2e", "CANCELLED")
    route = () => ({
      body: page([
        node(1, checks(run("test", "SUCCESS"), cancelled)),
        node(2, checks(run("test", "FAILURE"), cancelled)),
        node(3, checks(run("test", null), cancelled)),
        // Cancelled for a newer one on the same commit.
        node(4, checks(run("e2e", "SUCCESS"), cancelled)),
        // One that was skipped did not run in its place.
        node(5, checks(run("e2e", "SKIPPED"), cancelled)),
      ]),
    })
    const result = await list()
    expect(result.ok && result.pullRequests).toMatchObject([
      { checks: "cancelled", failed: [], cancelled: ["e2e"] },
      { checks: "failed", failed: ["test"], cancelled: ["e2e"] },
      { checks: "running", failed: [], cancelled: ["e2e"] },
      { checks: "passed", failed: [], cancelled: [] },
      { checks: "cancelled", failed: [], cancelled: ["e2e"] },
    ])
  })

  it("keeps the list when only the checks are refused", async () => {
    route = () => ({
      body: {
        ...page([node(1, rollup(null))]),
        errors: [
          {
            type: "FORBIDDEN",
            path: ["repository", "pullRequests", "nodes", 0, "commits"].concat(
              "nodes",
              "0",
              "commit",
              "statusCheckRollup",
            ),
          },
        ],
      },
    })
    expect(await list()).toMatchObject({
      ok: true,
      pullRequests: [{ checks: "unknown" }],
    })
  })

  it("returns a refusal, never the forge's words", async () => {
    route = () => ({
      body: { errors: [{ type: "RATE_LIMITED", message: "SECRET" }] },
    })
    expect(await list()).toMatchObject({ ok: false, code: "RATE_LIMITED" })
    route = () => ({
      body: {
        data: { repository: null },
        errors: [{ type: "NOT_FOUND", message: "SECRET" }],
      },
    })
    const gone = await list()
    expect(gone).toMatchObject({ ok: false, code: "NOT_FOUND" })
    expect(JSON.stringify(gone)).not.toContain("SECRET")
    route = () => ({ status: 500 })
    expect(await list()).toMatchObject({ ok: false, code: "UNAVAILABLE" })
  })

  it("asks a GitHub Enterprise server at its GraphQL address", () => {
    expect(graphqlUrl("https://api.github.com")).toBe(
      "https://api.github.com/graphql",
    )
    expect(graphqlUrl("https://git.example/api/v3")).toBe(
      "https://git.example/api/graphql",
    )
  })

  it("hears that a pull request changed", () => {
    const event = (action: string) =>
      parseGithubEvent(
        new Headers({
          "x-github-event": "pull_request",
          "x-github-delivery": "d1",
        }),
        {
          action,
          repository: { full_name: "acme/web" },
          pull_request: { number: 7 },
        },
      )
    for (const action of ["opened", "synchronize", "ready_for_review"]) {
      expect(event(action)).toMatchObject({
        type: "pull_request_changed",
        number: 7,
      })
    }
    const told = (name: string, payload: object) =>
      parseGithubEvent(
        new Headers({ "x-github-event": name, "x-github-delivery": "d2" }),
        { repository: { full_name: "acme/web" }, ...payload },
      )
    const finished = { type: "checks_finished" }
    expect(told("check_suite", { action: "completed" })).toMatchObject(finished)
    expect(told("check_run", { action: "completed" })).toMatchObject(finished)
    expect(told("check_run", { action: "created" })).toBeNull()
    expect(told("status", { state: "failure" })).toMatchObject(finished)
    expect(told("status", { state: "pending" })).toBeNull()
    expect(event("assigned")).toBeNull()
    expect(event("closed")).toMatchObject({ type: "pull_request_closed" })
  })
})
