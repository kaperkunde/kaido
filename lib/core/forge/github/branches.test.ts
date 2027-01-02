import { ok } from "@kaperkunde/next-kit"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import type { ForgeClient } from "../http"
import { fakeServer, type FakeReply, type FakeRequest } from "../test-server"
import { describeGithubFailure, readGithubBranches } from "./branches"

const check = (name: string, conclusion: string | null, extra = {}) => ({
  name,
  status: conclusion ? "COMPLETED" : "IN_PROGRESS",
  conclusion,
  detailsUrl: `https://github.test/job/${name}`,
  completedAt: conclusion ? "2026-12-10T12:05:00Z" : null,
  ...extra,
})

const suite = (id: string, extra: object = {}) => ({
  id,
  status: "COMPLETED",
  conclusion: "SUCCESS",
  createdAt: "2026-12-10T12:00:00Z",
  updatedAt: "2026-12-10T12:06:00Z",
  branch: { name: "main" },
  app: { slug: "github-actions" },
  workflowRun: {
    event: "push",
    url: `https://github.test/run/${id}`,
    workflow: { databaseId: 7, name: "release", state: "ACTIVE" },
  },
  checkRuns: { nodes: [check("build", "SUCCESS")] },
  ...extra,
})

const commit = (sha: string, suites: object[], extra: object = {}) => ({
  oid: sha,
  messageHeadline: `Change ${sha}`,
  associatedPullRequests: { nodes: [{ number: 5 }] },
  status: null,
  checkSuites: { nodes: suites },
  ...extra,
})

const answer = (commits: object[], extra: object = {}) => ({
  data: {
    repository: {
      main: { name: "main", target: { history: { nodes: commits } } },
    },
    again: [],
    ...extra,
  },
})

describe("what ran on GitHub's main branches", () => {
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
  const read = async (body: object, again: string[] = []) => {
    route = () => ({ body })
    const result = await readGithubBranches(client(), "acme/app", {
      second: null,
      again,
    })
    if (!result.ok) throw new Error(result.message)
    return result
  }
  const runs = async (...suites: object[]) =>
    (await read(answer([commit("abc", suites)]))).branches[0]!.runs

  it("gives one run for a workflow, with the failed job's page", async () => {
    const failed = suite("s1", {
      conclusion: "FAILURE",
      checkRuns: {
        nodes: [check("build", "SUCCESS"), check("publish", "FAILURE")],
      },
    })
    expect(await runs(failed)).toEqual([
      {
        key: "workflow:7",
        name: "release",
        workflow: true,
        state: "failed",
        suiteId: "s1",
        sha: "abc",
        title: "Change abc",
        pull: 5,
        url: "https://github.test/job/publish",
        startedAt: new Date("2026-12-10T12:00:00Z"),
        finishedAt: new Date("2026-12-10T12:05:00Z"),
        gone: false,
      },
    ])
  })

  it("knows running, cancelled, skipped and turned-off ones", async () => {
    const found = await runs(
      suite("s1", { status: "IN_PROGRESS", conclusion: null }),
      suite("s2", { conclusion: "CANCELLED" }),
      suite("s3", { conclusion: "SKIPPED" }),
      suite("s4", { conclusion: "TIMED_OUT" }),
      suite("s5", {
        workflowRun: {
          event: "schedule",
          url: "https://github.test/run/s5",
          workflow: { databaseId: 8, name: "old", state: "DISABLED_MANUALLY" },
        },
      }),
    )
    expect(found.map((run) => [run.state, run.gone])).toEqual([
      ["running", false],
      ["ignored", false],
      ["ignored", false],
      ["failed", false],
      ["passed", true],
    ])
  })

  it("leaves out what ran for another branch or for an issue", async () => {
    const found = await runs(
      suite("s1", { branch: { name: "topic" } }),
      suite("s2", { branch: null }),
      suite("s3", {
        workflowRun: {
          event: "issue_comment",
          url: "https://github.test/run/s3",
          workflow: { databaseId: 9, name: "bot", state: "ACTIVE" },
        },
      }),
    )
    expect(found).toEqual([])
  })

  it("goes by the check where the App may not see the workflow", async () => {
    const body = {
      ...answer([
        commit("abc", [
          suite("s1", {
            workflowRun: null,
            checkRuns: {
              nodes: [check("build", "SUCCESS"), check("publish", "FAILURE")],
            },
          }),
        ]),
      ]),
      errors: [
        {
          type: "FORBIDDEN",
          path: ["repository", "main", "target", "workflowRun"],
        },
      ],
    }
    const { branches } = await read(body)
    expect(
      branches[0]!.runs.map((run) => [run.key, run.workflow, run.state]),
    ).toEqual([
      ["check:github-actions/build", false, "passed"],
      ["check:github-actions/publish", false, "failed"],
    ])
  })

  it("reads commit statuses as checks", async () => {
    const context = (state: string) => ({
      context: "deploy",
      state,
      targetUrl: "https://deploy.test/1",
      createdAt: "2026-12-10T12:00:00Z",
    })
    const { branches } = await read(
      answer([
        commit("abc", [], { status: { contexts: [context("ERROR")] } }),
        commit("def", [], { status: { contexts: [context("PENDING")] } }),
      ]),
    )
    expect(branches[0]!.runs).toMatchObject([
      { key: "status:deploy", state: "failed", suiteId: null },
      { key: "status:deploy", state: "running" },
    ])
  })

  it("asks after older runs, and says which are gone", async () => {
    const old = { ...suite("s1"), commit: commit("old", []) }
    const result = await read(answer([], { again: [old, null] }), ["s1", "s2"])
    expect(result.again).toMatchObject([{ suiteId: "s1", sha: "old" }])
    expect(result.missing).toEqual(["s2"])
  })

  it("does not take a refusal for an empty branch", async () => {
    route = () => ({
      body: { data: null, errors: [{ type: "RATE_LIMITED" }] },
    })
    expect(
      await readGithubBranches(client(), "acme/app", {
        second: "dev",
        again: [],
      }),
    ).toMatchObject({ ok: false, code: "RATE_LIMITED" })
  })

  it("names the failed step and the errors, never a passed job's", async () => {
    route = () => ({
      body: {
        data: {
          node: {
            checkRuns: {
              nodes: [
                { name: "build", conclusion: "SUCCESS", title: "fine" },
                {
                  name: "publish",
                  conclusion: "FAILURE",
                  title: null,
                  summary: null,
                  steps: {
                    nodes: [
                      { name: "Install", conclusion: "SUCCESS" },
                      { name: "Publish", conclusion: "FAILURE" },
                    ],
                  },
                  annotations: {
                    nodes: [
                      {
                        annotationLevel: "WARNING",
                        title: null,
                        message: "old node",
                      },
                      {
                        annotationLevel: "FAILURE",
                        title: "npm",
                        message: "403 Forbidden",
                      },
                    ],
                  },
                },
              ],
            },
          },
        },
      },
    })
    expect(await describeGithubFailure(client(), "s1", null)).toEqual(
      ok({ step: "publish: Publish", output: "npm: 403 Forbidden" }),
    )
  })

  describe("the errors noted on a job", () => {
    const note = (title: string, message: string, path = ".github") => ({
      annotationLevel: "FAILURE",
      title,
      message,
      path,
      location: { start: { line: 48 } },
    })
    const exit = note("", "Process completed with exit code 1.")
    const told = async (nodes: object[], summary: string | null = null) => {
      const job = { name: "ci", conclusion: "FAILURE", title: null, summary }
      const node = { ...job, annotations: { nodes } }
      route = () => ({ body: { data: { node } } })
      const found = await describeGithubFailure(client(), "r1", "ci")
      return found.ok && found.output ? found.output.split("\n") : []
    }
    const diff = Array.from({ length: 40 }, (_, index) => `+ line ${index}`)

    it("begin with the test and what it expected, not the exit code", async () => {
      const test = "src/a.test.ts > sums > adds"
      const message = ["AssertionError: expected 3 to be 4", "", ...diff]
      const lines = await told(
        [exit, note(test, message.join("\n"), "src/a.test.ts")],
        "What the job wrote",
      )
      expect(lines[0]).toBe(
        "src/a.test.ts:48 > sums > adds: AssertionError: expected 3 to be 4",
      )
      expect(lines).toHaveLength(13)
      expect(lines.at(-1)).toBe("What the job wrote")
      expect(lines.join()).not.toContain("exit code")
    })

    it("name every test that failed before they show a diff", async () => {
      const failing = (count: number) =>
        Array.from({ length: count }, (_, index) =>
          note(`test ${index}`, ["Error: no", ...diff].join("\n"), "a.ts"),
        )
      const some = await told(failing(4))
      expect(some.filter((line) => line.endsWith("Error: no"))).toHaveLength(4)
      const many = await told(failing(9))
      expect(many).toHaveLength(12)
      expect(many.at(-1)).toBe("There are more errors than these.")
    })

    it("keep the error where the name is long or said twice", async () => {
      const name = `[chromium] › e2e/a.spec.ts:3:1 › ${"long ".repeat(40)}end`
      const message = `  1) ${name} ─────\n\n    Error: not visible`
      expect(await told([note(name, message, "e2e/a.spec.ts")])).toEqual([
        name,
        "    Error: not visible",
      ])
    })

    it("say where a linter found something, and the exit code alone", async () => {
      expect(await told([exit, note("", "Unused name", "src/a.ts")])).toEqual([
        "src/a.ts:48: Unused name",
      ])
      expect(await told([exit])).toEqual([exit.message])
    })
  })

  it("says why one check failed, by its own id", async () => {
    route = () => ({
      body: {
        data: {
          node: {
            name: "ci",
            conclusion: "FAILURE",
            title: null,
            summary: null,
            steps: { nodes: [{ name: "pnpm lint", conclusion: "FAILURE" }] },
            annotations: { nodes: [] },
          },
        },
      },
    })
    expect(await describeGithubFailure(client(), "r1", "ci")).toEqual(
      ok({ step: "ci: pnpm lint", output: null }),
    )
  })

  it("says why a job was cancelled where none failed", async () => {
    const job = (name: string, conclusion: string, message: string) => ({
      name,
      conclusion,
      title: null,
      summary: null,
      annotations: {
        nodes: [{ annotationLevel: "FAILURE", title: null, message }],
      },
    })
    const lost = job("e2e", "CANCELLED", "The job was not acquired by Runner")
    const describe = (...nodes: object[]) => {
      route = () => ({ body: { data: { node: { checkRuns: { nodes } } } } })
      return describeGithubFailure(client(), "s1", null)
    }
    expect(
      await describe({ name: "build", conclusion: "SUCCESS" }, lost),
    ).toEqual(ok({ step: "e2e", output: "The job was not acquired by Runner" }))
    expect(await describe(lost, job("build", "FAILURE", "exit 1"))).toEqual(
      ok({ step: "build", output: "exit 1" }),
    )
  })

  describe("a job that failed while its machine was set up", () => {
    const FULL = "No space left on device : '/work/_actions'"
    const job = (
      message: string,
      steps: [string, string | null][],
      conclusion = "FAILURE",
    ) => ({
      name: "image",
      conclusion,
      title: null,
      summary: null,
      steps: {
        nodes: steps.map(([name, ended]) => ({ name, conclusion: ended })),
      },
      annotations: {
        nodes: [{ annotationLevel: "FAILURE", title: null, message }],
      },
    })
    const SETUP: [string, string | null][] = [
      ["Set up job", "FAILURE"],
      ["Build", "SKIPPED"],
      ["Complete job", "SUCCESS"],
    ]
    const proven = async (...nodes: object[]) => {
      route = () => ({ body: { data: { node: { checkRuns: { nodes } } } } })
      const found = await describeGithubFailure(client(), "s1", null)
      return found.ok && found.setup === true
    }

    it("is told apart where nothing of the workflow ran", async () => {
      expect(await proven(job(FULL, SETUP))).toBe(true)
      expect(
        await proven({ name: "lint", conclusion: "SUCCESS" }, job(FULL, SETUP)),
      ).toBe(true)
    })

    it("proves nothing with another error, step or job", async () => {
      const missing = "Unable to resolve action acme/gone@v1, not found"
      expect(await proven(job(missing, SETUP))).toBe(false)
      expect(await proven(job(FULL, []))).toBe(false)
      // A step of the workflow with the same name, or one that filled the disk.
      for (const steps of [
        [["Set up job", "SUCCESS"], ...SETUP],
        [
          ["Set up job", "SUCCESS"],
          ["Build", "FAILURE"],
        ],
        [
          ["Set up job", "FAILURE"],
          ["Build", "SUCCESS"],
        ],
      ] as [string, string | null][][]) {
        expect(await proven(job(FULL, steps))).toBe(false)
      }
      expect(
        await proven(
          job(FULL, SETUP),
          job("expected 3 to be 4", [
            ["Set up job", "SUCCESS"],
            ["Test", "FAILURE"],
          ]),
        ),
      ).toBe(false)
      expect(await proven(job(FULL, SETUP, "CANCELLED"))).toBe(false)
    })
  })

  it("asks for the newest check suites of a commit", async () => {
    await read(answer([]))
    expect(JSON.stringify(server.requests[0]!.body)).toContain(
      "checkSuites(last: 20)",
    )
  })
})
