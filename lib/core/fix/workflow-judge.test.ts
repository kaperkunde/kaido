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
import {
  makeOrg,
  makeApp,
  makeIssue,
  makeRepo,
  makeReport,
} from "@/test/factories"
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
import { WORKFLOW_TOOL } from "./workflow-judge"

vi.mock("@/lib/core/review/hooks", () => ({ fixRunSettled: vi.fn() }))

const CI = ".github/workflows/ci.yml"
const CANCELS =
  "@@ -3,3 +3,6 @@ on:\n   pull_request:\n \n+concurrency:\n+  group: ci-${{ github.ref }}\n+  cancel-in-progress: true\n jobs:"
const GRANTS =
  "@@ -3,2 +3,4 @@ on:\n \n+permissions:\n+  contents: write\n jobs:"

const WORKFLOW = `on:
  pull_request:
jobs:
  test:
    steps:
      - uses: actions/checkout@v4.1.0
      - run: bash scripts/x.sh
`
const BY_HAND = "@@ -2 +2,2 @@ on:\n   pull_request:\n+  workflow_dispatch:"
const BY_HAND_NIGHTLY = "@@ -2 +2,2 @@ on:\n   schedule:\n+  workflow_dispatch:"
const READS = `permissions: { contents: read }\n${WORKFLOW}`
const NIGHTLY = READS.replace(
  "pull_request:",
  "schedule: [{ cron: 1 1 * * * }]",
)
/** The whole file before, where it is another one. */
const BEFORE: Record<string, string> = {
  [BY_HAND]: READS,
  [BY_HAND_NIGHTLY]: NIGHTLY,
}
/** The whole file after each of them. */
const AFTER: Record<string, string> = {
  [CANCELS]: `concurrency:
  group: ci-\${{ github.ref }}
  cancel-in-progress: true
${WORKFLOW}`,
  [GRANTS]: `permissions: { contents: write }\n${WORKFLOW}`,
  [BY_HAND]: READS.replace("jobs:", "  workflow_dispatch:\njobs:"),
  [BY_HAND_NIGHTLY]: NIGHTLY.replace("jobs:", "  workflow_dispatch:\njobs:"),
}

const change = (patch: string, path = CI): ForgeFileChange => ({ path, patch })
const SCRIPT = change("@@ -1 +1 @@\n-a\n+b", "scripts/x.sh")

describe("a workflow change of the fixer", () => {
  let test: TestDb
  let fakes: ReturnType<typeof useFakes>
  let llm: Awaited<ReturnType<typeof createFakeLlm>>
  let restore: () => void
  let gives: { verdict: string; why: string } | null
  let asked: number
  let prompt: string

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
    prompt = ""
    llm.setScript((request) => {
      asked++
      prompt = JSON.stringify(request)
      return gives
        ? { calls: [{ name: WORKFLOW_TOOL, args: gives }] }
        : { text: "Routine!" }
    })
    await test.db.organization.deleteMany()
    await test.db.modelState.deleteMany()
    await test.pg.exec("DELETE FROM queue.jobs")
  })

  /** The forge has the files as they are with these changes. */
  function hasFiles(repo: string, changes: ForgeFileChange[], script = "b") {
    const { texts } = fakes.forge
    const workflow = changes.find(({ path }) => path === CI)?.patch ?? ""
    texts.set(`${repo}:${CI}`, {
      before: BEFORE[workflow] ?? WORKFLOW,
      after: AFTER[workflow] ?? WORKFLOW,
    })
    texts.set(`${repo}:scripts/x.sh`, { before: "a", after: script })
  }

  const merges = () => bench.calls("mergePullRequest")

  /** A fix that a person chose, which Kaido merges into dev, was pushed. */
  async function pushed(
    changes: ForgeFileChange[],
    settings: Partial<Prisma.RepoUncheckedCreateInput> = {},
    source: "human" | "ai" = "human",
    script?: string,
  ) {
    const app = await makeApp(test.db, {
      // A stranger's report starts a fix here.
      orgId: (await makeOrg(test.db, { askUntrusted: false })).id,
    })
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
    hasFiles(repo.fullName, changes, script)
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

  it("shows the model which versions and scripts it is about", async () => {
    const patch = `${CANCELS}\n       - uses: actions/checkout@v4.1.0 # root@host`
    AFTER[patch] = AFTER[CANCELS]!
    const run = await pushed([change(patch), SCRIPT])
    expect(run.state).toBe("merged")
    expect(prompt).toContain("actions/checkout@v4.1.0 # root@host")
    expect(prompt).toContain("run by a workflow: scripts/x.sh")
  })

  it("merges a start by hand, and shows the model the whole workflow", async () => {
    expect((await pushed([change(BY_HAND)])).state).toBe("merged")
    expect(asked).toBe(1)
    expect(prompt).toContain(`All of ${CI} after the change`)
    expect(prompt).toContain("run: bash scripts/x.sh")
  })

  it.each<[string, string, string]>([
    ["publishes", BY_HAND, "npm publish"],
    ["reaches another system", BY_HAND, "ssh box ./restart"],
    ["runs what cannot be followed", BY_HAND_NIGHTLY, 'bash "$1"'],
  ])(
    "asks a person about a start by hand of a script that %s",
    async (_, patch, script) => {
      const why = patch === BY_HAND ? "byHand" : "byHandOpen"
      expect(await pushed([change(patch)], {}, "human", script)).toMatchObject({
        state: "pr_for_human",
        outcome: expect.stringContaining(WORKFLOW_JUDGE[why]),
      })
      expect(asked).toBe(0)
    },
  )

  it("asks the model where pull requests run that already", async () => {
    const run = await pushed([change(BY_HAND)], {}, "human", 'bash "$1"')
    expect(run.state).toBe("merged")
    expect(asked).toBe(1)
  })

  it("asks a person where the change is too long to read whole", async () => {
    const patch = `${CANCELS}\n+# ${"a".repeat(20_000)}`
    AFTER[patch] = AFTER[CANCELS]!
    expect(await pushed([change(patch)])).toMatchObject({
      state: "pr_for_human",
      outcome: expect.stringContaining(WORKFLOW_JUDGE.tooLarge),
    })
    expect(asked).toBe(0)
  })

  it("waits where the forge does not give the files for now", async () => {
    fakes.forge.refuseTexts = true
    const run = await pushed([change(CANCELS)])
    expect(run).toMatchObject({
      state: "branch_pushed",
      error: "The forge did not answer.",
    })
    fakes.forge.refuseTexts = false
    await bench.pass(5)
    expect(
      (await test.db.fixRun.findUniqueOrThrow({ where: { id: run.id } })).state,
    ).toBe("waiting_ci")
  })

  describe("with a script that a workflow runs", () => {
    const asks = WORKFLOW_JUDGE.scripts("scripts/x.sh")

    it.each<["human" | "ai", ForgeFileChange[]]>([
      ["human", [SCRIPT]],
      ["ai", [SCRIPT]],
      ["human", [change(CANCELS), SCRIPT]],
    ])("is a person's where that publishes (%#)", async (source, changes) => {
      const run = await pushed(changes, {}, source, "npm publish")
      expect(run).toMatchObject({
        state: "pr_for_human",
        outcome: expect.stringContaining(asks),
        protectedWhy: expect.stringContaining(asks),
      })
      expect(run.protectedFiles).toHaveLength(1)
      expect(asked).toBe(0)
      expect(merges()).toEqual([])
    })

    it.each<[Partial<Prisma.RepoUncheckedCreateInput>, string]>([
      [{}, "echo b"],
      [{ judgeWorkflows: false }, "npm publish"],
    ])("merges like any other where not (%#)", async (settings, script) => {
      const run = await pushed([SCRIPT], settings, "ai", script)
      expect(run).toMatchObject({ state: "merged", protectedFiles: [] })
      expect(asked).toBe(0)
    })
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
    async function fixed(
      patch: string,
      judgeWorkflows = true,
      more?: ForgeFileChange[],
    ) {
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
      const changes = more ?? [change(patch)]
      fakes.forge.patches.set(`${repo.fullName}#1`, changes)
      hasFiles(repo.fullName, changes, "npm publish")
      const files = changes.map(({ path }) => path)
      const { branch } = await bench.push(repo.id, { files })
      const pushed = `${repo.fullName}:topic-1...${branch}`
      const diff = fakes.forge.diffs.get(pushed)!
      fakes.forge.diffs.set(pushed, { ...diff, changes })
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

    it("takes one more press for a script that publishes", async () => {
      expect(await fixed("", true, [SCRIPT])).toMatchObject({
        state: "passed",
        protectedFiles: ["scripts/x.sh"],
        protectedWhy: expect.stringContaining(
          WORKFLOW_JUDGE.scripts("scripts/x.sh"),
        ),
      })
      expect(merges()).toEqual([])
      const other = await fixed("", false, [SCRIPT])
      expect(other.state).toBe("merged")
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
