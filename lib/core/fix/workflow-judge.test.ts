import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest"

import type { ForgeFileChange } from "@/lib/core/contracts/forge"
import { WORKFLOW_JUDGE } from "@/lib/strings/fix"
import { createTestDb, type TestDb } from "@/test/db"
import { makeApp, makeIssue, makeRepo, makeReport } from "@/test/factories"
import {
  createFakeLlm,
  resetOverrides,
  useFakes,
  useLlmEnv,
} from "@/test/fakes"
import { ciCheck, pullBench } from "@/test/pulls"
import type { Prisma } from "@/lib/generated/prisma/client"
import { requestMerge } from "@/lib/core/pulls/merge"

import { queueFixRun } from "./queue"
import { byRule, WORKFLOW_TOOL } from "./workflow-judge"

vi.mock("@/lib/core/review/hooks", () => ({ fixRunSettled: vi.fn() }))

const CI = ".github/workflows/ci.yml"
const CANCELS =
  "@@ -3,3 +3,6 @@ on:\n   pull_request:\n \n+concurrency:\n+  group: ci-${{ github.ref }}\n+  cancel-in-progress: true\n jobs:"
const GRANTS =
  "@@ -3,2 +3,4 @@ on:\n \n+permissions:\n+  contents: write\n jobs:"

const change = (patch: string | null, path = CI): ForgeFileChange => ({
  path,
  patch,
})
const line = (added: string, removed?: string) =>
  change(
    `@@ -1,3 +1,3 @@\n a\n${removed === undefined ? "" : `-${removed}\n`}+${added}\n b`,
  )

describe("the fixed rules", () => {
  it.each([
    ["concurrency", change(CANCELS)],
    ["a runner", line("runs-on: ubuntu-24.04", "runs-on: ubuntu-latest")],
    ["a cache", line("- uses: actions/cache@v5")],
    [
      "a version",
      line("  uses: pnpm/action-setup@v5", "- uses: pnpm/action-setup@v4"),
    ],
    ["a job order", line("needs: [lint]", "needs: [test]")],
    ["a tool", line("node-version: 24", "node-version: 22")],
  ])("leave %s to the model", (_, file) => {
    expect(byRule([file])).toBeNull()
  })

  it.each<[string, ForgeFileChange]>([
    ["permissions", change(GRANTS)],
    ["permissions", line("      id-token: write")],
    ["permissions", line("permissions: read-all")],
    ["secrets", line("KEY: ${{ secrets.KEY }}")],
    ["secrets", line("env: x", "KEY: ${{ secrets.KEY }}")],
    ["secrets", line("GH: ${{ github.token }}")],
    ["triggers", line("on: [push, pull_request_target]")],
    ["triggers", line("  workflow_run:")],
    ["triggers", line("  schedule:")],
    ["deploy", line("- run: npm publish")],
    ["deploy", line("needs: [deploy]")],
    ["deploy", line("environment: production")],
    ["weaker", line("continue-on-error: true")],
    ["weaker", line("- run: pnpm test || true")],
    ["newAction", line("- uses: someone/thing@v1")],
    ["newAction", line("- { uses: 'someone/thing@v1' }")],
    ["newAction", line("- uses: other/setup@v4", "- uses: pnpm/setup@v4")],
    ["unreadable", line('"permi\\x73sions": {}')],
    ["wholeFile", change("@@ -0,0 +1 @@\n+jobs:")],
    ["wholeFile", change("@@ -1 +0,0 @@\n-jobs:")],
    ["wholeFile", { ...change(CANCELS), from: ".github/workflows/a.yml" }],
    ["wholeFile", { ...change(null), from: "docs/ci.yml" }],
    ["otherFiles", change("@@ -1 +1 @@\n+a", ".github/CODEOWNERS")],
    ["otherFiles", change("@@ -1 +1 @@\n+a", ".github/workflows/a/run.sh")],
    ["unread", change(null)],
  ])("give %s to a person (%#)", (why, file) => {
    const said = WORKFLOW_JUDGE[why as "deploy"]
    expect(byRule([change(CANCELS), file])).toBe(said)
  })
})

describe("a workflow change of the fixer", () => {
  let test: TestDb
  let fakes: ReturnType<typeof useFakes>
  let llm: Awaited<ReturnType<typeof createFakeLlm>>
  let restore: () => void
  let gives: { verdict: string; why: string } | null
  let asked: number

  const bench = pullBench(
    () => test,
    () => fakes,
  )

  beforeAll(async () => {
    test = await createTestDb()
    llm = await createFakeLlm()
    restore = useLlmEnv(llm.baseURL)
  })
  afterAll(async () => {
    restore()
    await llm.close()
    await test.close()
  })
  beforeEach(async () => {
    resetOverrides()
    fakes = useFakes()
    bench.reset()
    asked = 0
    gives = { verdict: "routine", why: "It cancels outdated runs." }
    llm.setScript(() => {
      asked++
      return gives
        ? { calls: [{ name: WORKFLOW_TOOL, args: gives }] }
        : { text: "Routine!" }
    })
    await test.db.organization.deleteMany()
    await test.db.modelState.deleteMany()
    await test.pg.exec("DELETE FROM queue.jobs")
  })

  const merges = () => bench.calls("mergePullRequest")

  /** A fix that a person chose, which Kaido merges into dev, was pushed. */
  async function pushed(
    changes: ForgeFileChange[],
    settings: Partial<Prisma.RepoUncheckedCreateInput> = {},
    source: "human" | "ai" = "human",
  ) {
    const app = await makeApp(test.db)
    const repo = await makeRepo(test.db, {
      appId: app.id,
      strategy: "merge_dev",
      targetBranch: "dev",
      protectedPaths: [".github/**", "infra/**"],
      judgeWorkflows: true,
      ...settings,
    })
    const issue = await makeIssue(test.db, {
      appId: app.id,
      status: "fix_running",
    })
    await makeReport(test.db, { issueId: issue.id })
    const verdict = await test.db.verdict.create({
      data: { issueId: issue.id, source, kind: "fix", state: "executed" },
    })
    const queued = await queueFixRun(test.db, {
      issueId: issue.id,
      repoId: repo.id,
    })
    if (!queued.ok) throw new Error(queued.message)
    const { id } = queued.fixRun
    await test.db.fixRun.update({
      where: { id },
      data: { verdictId: verdict.id },
    })
    await bench.pass()
    const read = () => test.db.fixRun.findUniqueOrThrow({ where: { id } })
    const branch = "claude/task-one"
    fakes.forge.branches.add(`${repo.fullName}:${branch}`)
    fakes.forge.diffs.set(`${repo.fullName}:${branch}`, {
      files: changes.map(({ path }) => path),
      additions: 1,
      deletions: 1,
      changes,
    })
    fakes.fixer.set((await read()).sessionId!, {
      state: "turn_ended",
      branch,
      lastMessage: { text: "KAIDO-NOTE\nProtected: ci.yml, to save time." },
    })
    await bench.pass()
    await bench.pass()
    const run = await read()
    if (run.state === "waiting_ci") {
      fakes.forge.patches.set(`${repo.fullName}#${run.prNumber}`, changes)
      const head = await fakes.forge.getBranch(repo.fullName, branch)
      fakes.forge.checks.set(head.ok ? head.branch!.sha : "", [
        ciCheck("passed"),
      ])
      await bench.pass(5)
      await bench.pass(5)
    }
    return read()
  }

  it("merges like any other where it is routine, and is judged once", async () => {
    const run = await pushed([
      change("@@ -1 +1 @@\n+a", "src/a.ts"),
      change(CANCELS),
    ])
    expect(run).toMatchObject({ state: "merged", protectedFiles: [] })
    expect(merges()).toMatchObject([
      { args: [run.prNumber, expect.anything(), { workflows: true }] },
    ])
    expect(asked).toBe(1)
  })

  it("asks a person, and says why, where the model finds it is not", async () => {
    gives = { verdict: "person", why: "It runs a script from a new site." }
    const run = await pushed([change(CANCELS)])
    expect(run).toMatchObject({
      state: "pr_for_human",
      protectedFiles: [CI],
      outcome: expect.stringContaining("It runs a script from a new site."),
      protectedWhy: expect.stringContaining("to save time. Look at that"),
    })
    expect(merges()).toEqual([])
  })

  it("asks a person about security whatever the model would say", async () => {
    const run = await pushed([change(GRANTS)])
    expect(run).toMatchObject({
      state: "pr_for_human",
      outcome: expect.stringContaining(WORKFLOW_JUDGE.permissions),
    })
    expect(asked).toBe(0)
  })

  it("asks a person where the model gives no usable answer", async () => {
    gives = null
    expect(await pushed([change(CANCELS)])).toMatchObject({
      state: "pr_for_human",
      outcome: expect.stringContaining(WORKFLOW_JUDGE.noAnswer),
    })
    expect(await test.db.workflowJudgement.count()).toBe(0)
  })

  it.each<
    [string, Partial<Prisma.RepoUncheckedCreateInput>, "human" | "ai", string[]]
  >([
    ["the switch is off", { judgeWorkflows: false }, "human", []],
    ["they are merged on GitHub", { mergeWorkflows: false }, "human", []],
    ["no person wanted the work", {}, "ai", []],
    ["another protected file changed too", {}, "human", ["infra/a.tf"]],
  ])("is a person's where %s", async (_, settings, source, more) => {
    const files = more.map((path) => change("@@ -1 +1 @@\n+a", path))
    const run = await pushed([change(CANCELS), ...files], settings, source)
    expect(run.state).toBe("pr_for_human")
    expect(asked).toBe(0)
    expect(merges()).toEqual([])
  })

  it("is a person's where the App may not merge workflows", async () => {
    fakes.forge.workflows = false
    expect(await pushed([change(CANCELS)])).toMatchObject({
      state: "pr_for_human",
      outcome: WORKFLOW_JUDGE.notPermitted,
    })
  })

  describe("on a pull request that somebody pressed Merge for", () => {
    async function fixed(patch: string, judgeWorkflows = true) {
      const repo = await bench.repo({ judgeWorkflows })
      bench.open(repo.fullName, 1)
      const asks = await requestMerge(test.db, {
        repoId: repo.id,
        orgId: repo.orgId,
        number: 1,
        head: "sha:topic-1",
        base: "main",
        fix: true,
        acceptNoChecks: false,
        by: "Kim",
        mcp: false,
        now: bench.now(),
      })
      expect(asks).toMatchObject({ ok: true })
      await bench.pass()
      fakes.forge.patches.set(`${repo.fullName}#1`, [change(patch)])
      await bench.push(repo.id, { files: [CI] })
      await bench.pass()
      await bench.pass(5)
      return bench.run(repo.id)
    }

    it("merges at that press where it is routine", async () => {
      expect((await fixed(CANCELS)).state).toBe("merged")
      expect(merges()).toMatchObject([
        { args: [1, expect.anything(), { workflows: true }] },
      ])
    })

    it.each([
      [GRANTS, true],
      [CANCELS, false],
    ])("takes one more press where not (%#)", async (patch, on) => {
      const run = await fixed(patch, on)
      expect(run).toMatchObject({ state: "passed", protectedFiles: [CI] })
      expect(
        run.protectedWhy?.includes(WORKFLOW_JUDGE.permissions) ?? false,
      ).toBe(on)
      expect(merges()).toEqual([])
    })
  })
})
