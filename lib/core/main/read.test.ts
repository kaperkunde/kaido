import { resumeIssue } from "@/lib/core/issues/hold"
import { fail } from "@kaperkunde/next-kit"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import type { ForgeBranchRun } from "@/lib/core/contracts/forge"
import { fixRunSettled } from "@/lib/core/review/hooks"
import { tick as fixTick } from "@/lib/core/fix/tick"
import { setPause } from "@/lib/core/fix/usage"
import { handleForgeWebhook } from "@/lib/core/forge/webhook"
import { waitingForYou } from "@/lib/core/issues/waiting"
import { publicIssue } from "@/lib/core/portal/status"
import { applyDecision, approveReview } from "@/lib/core/review/execute"
import { issuesToReview } from "@/lib/core/review/select"
import { signBody } from "@/lib/core/security/hmac"
import type { FixState, Prisma } from "@/lib/generated/prisma/client"
import { createTestDb, type TestDb } from "@/test/db"
import { makeAdmin, makeApp, makeGithubApp, makeRepo } from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"

import { listMainBranches } from "./list"
import { tick } from "./read"

const MINUTE = 60_000
const start = Date.parse("2026-12-10T12:00:00Z")
const at = (minutes: number) => new Date(start + minutes * MINUTE)

const run = (
  minute: number,
  state: ForgeBranchRun["state"],
  extra: Partial<ForgeBranchRun> = {},
): ForgeBranchRun => ({
  key: "workflow:1",
  name: "release",
  workflow: true,
  state,
  suiteId: `suite-${minute}`,
  sha: `sha${minute}`.padEnd(40, "0"),
  title: `Change ${minute}`,
  pull: 12,
  url: `https://github.test/runs/${minute}`,
  startedAt: at(minute),
  finishedAt: state === "running" ? null : at(minute),
  gone: false,
  ...extra,
})

describe("main branches", () => {
  let test: TestDb
  let fakes: ReturnType<typeof useFakes>
  let repo: Awaited<ReturnType<typeof makeRepo>>
  let clock: number
  let by: { userId: string; name: string }

  beforeAll(async () => {
    test = await createTestDb()
    await makeGithubApp(test.db)
    by = { userId: (await makeAdmin(test.db)).id, name: "Sam" }
  })
  afterAll(() => test.close())
  beforeEach(async () => {
    resetOverrides()
    fakes = useFakes()
    await test.db.repo.deleteMany()
    await test.db.issue.deleteMany()
    clock = 0
    repo = await makeRepo(test.db)
    // Its fixes wait for a person. "fixed by itself" has them start alone.
    await test.db.app.updateMany({ data: { alwaysReviewFixes: true } })
  })

  const shows = (...runs: ForgeBranchRun[]) =>
    fakes.forge.branchRuns.set(`${repo.fullName}:main`, runs)
  /** The scheduler comes round at this minute. */
  const pass = async (minute: number) => {
    clock = minute
    await tick(test.db, at(minute))
  }
  const reads = () =>
    fakes.forge.calls.filter((call) => call.method === "readBranchRuns")
  const issues = () => test.db.issue.findMany({ orderBy: { number: "asc" } })
  const only = async () => {
    const all = await issues()
    expect(all).toHaveLength(1)
    return all[0]!
  }
  const lines = async (issueId: string) =>
    (
      await test.db.activityEntry.findMany({
        where: { issueId },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      })
    ).map((entry) => entry.body)
  const shown = async () =>
    (await listMainBranches(test.db, repo.orgId)).repositories[0]!.checks
  /** What the overview asks about. */
  const failing = async () => {
    const { repositories, ...counts } = await listMainBranches(
      test.db,
      repo.orgId,
      { failing: true },
    )
    return { ...counts, checks: repositories.flatMap(({ checks }) => checks) }
  }
  /** It failed long enough to be an issue. */
  const broken = async () => {
    shows(run(0, "failed"))
    await pass(10)
    return only()
  }
  const approve = async (issueId: string) => {
    const done = await approveReview(test.db, { issueId, by, now: at(clock) })
    expect(done.ok).toBe(true)
    return test.db.fixRun.findFirstOrThrow({
      where: { issueId },
      orderBy: { number: "desc" },
    })
  }
  const setRun = (id: string, state: FixState, extra = {}) =>
    test.db.fixRun.update({ where: { id }, data: { state, ...extra } })

  describe("reading", () => {
    it("reads repositories with fixing off too, but only GitHub's", async () => {
      await test.db.repo.update({
        where: { id: repo.id },
        data: { fixingEnabled: false },
      })
      await pass(0)
      expect(reads()).toHaveLength(1)
      await test.db.forgeConnection.update({
        where: { id: repo.connectionId },
        data: { provider: "forgejo" },
      })
      await pass(30)
      expect(reads()).toHaveLength(1)
    })

    it("reads the branch fixes are merged into as well", async () => {
      await test.db.repo.update({
        where: { id: repo.id },
        data: { targetBranch: "dev" },
      })
      fakes.forge.branchRuns.set(`${repo.fullName}:dev`, [run(0, "failed")])
      shows(run(0, "passed"))
      await pass(0)
      expect(await shown()).toMatchObject([
        { branch: "dev", state: "failing" },
        { branch: "main", state: "passing" },
      ])
    })

    it("reads every 5 minutes, every 2 while something fails", async () => {
      shows(run(0, "passed"))
      for (const minute of [0, 2, 4, 5]) await pass(minute)
      expect(reads()).toHaveLength(2)
      shows(run(6, "failed"))
      for (const minute of [10, 11, 12]) await pass(minute)
      expect(reads()).toHaveLength(4)
    })

    it("keeps what it knew when the forge refuses, and backs off", async () => {
      shows(run(0, "failed"))
      await pass(0)
      let asked = 0
      fakes.forge.readBranchRuns = async () => {
        asked++
        return fail("RATE_LIMITED", "GitHub is rate limiting.")
      }
      for (const minute of [2, 4, 11, 12]) await pass(minute)
      expect(asked).toBe(2)
      const { repositories, failing } = await listMainBranches(
        test.db,
        repo.orgId,
      )
      expect(failing).toBe(1)
      expect(repositories[0]).toMatchObject({
        error: "GitHub is rate limiting.",
        readAt: at(0).toISOString(),
      })
    })

    const merged = {
      action: "closed",
      pull_request: { number: 1, merged: true },
    }
    const suite = (head_branch: string) => ({
      action: "completed",
      check_suite: { head_branch },
    })
    it.each<[string, string, object, number]>([
      ["a merge", "pull_request", merged, 2],
      ["a check on it", "check_suite", suite("main"), 2],
      [
        "a status on it",
        "status",
        { state: "success", branches: [{ name: "main" }] },
        2,
      ],
      ["not after one on another branch", "check_suite", suite("topic"), 1],
    ])("reads again right after %s", async (_name, event, extra, times) => {
      shows(run(0, "passed"))
      await pass(0)
      const connection = await test.db.forgeConnection.findUniqueOrThrow({
        where: { id: repo.connectionId },
      })
      const rawBody = JSON.stringify({
        installation: { id: Number(connection.installationId) },
        repository: { full_name: repo.fullName },
        ...extra,
      })
      await handleForgeWebhook(test.db, {
        provider: "github",
        rawBody,
        headers: new Headers({
          "x-github-event": event,
          "x-github-delivery": `main-${repo.id}`,
          "x-hub-signature-256": signBody("test-secret", rawBody),
        }),
        now: at(1),
      })
      await pass(2)
      expect(reads()).toHaveLength(times)
    })

    it("lists what fails first", async () => {
      shows(
        run(0, "passed", { key: "workflow:2", name: "ci" }),
        run(0, "failed"),
      )
      await makeRepo(test.db, { orgId: repo.orgId, fullName: "acme/a-first" })
      await pass(0)
      const list = await listMainBranches(test.db, repo.orgId)
      expect(list.repositories[0]?.checks.map((row) => row.name)).toEqual([
        "release",
        "ci",
      ])
      const failing = await listMainBranches(test.db, repo.orgId, {
        failing: true,
      })
      expect(failing.repositories).toMatchObject([
        { checks: [{ name: "release" }] },
      ])
    })
  })

  describe("the issue", () => {
    it("waits for a person, with the facts and the fix suggested", async () => {
      fakes.forge.failures.set("suite-0", {
        step: "publish: Publish to npm",
        output: "Error: 403\ntoken=abcdef123456",
      })
      const issue = await broken()
      expect(issue).toMatchObject({
        status: "waiting_review",
        kind: "bug",
        title: `release fails on main of ${repo.fullName}`,
      })
      const report = await test.db.report.findFirstOrThrow({
        where: { issueId: issue.id },
      })
      for (const words of [
        repo.fullName,
        "Branch: main",
        "Workflow: release",
        "publish: Publish to npm",
        "sha0000 Change 0 (pull request #12)",
        "https://github.test/runs/0",
        "Error: 403",
      ]) {
        expect(report.text).toContain(words)
      }
      expect(report.text).not.toContain("abcdef123456")
      expect(
        await test.db.verdict.findFirst({ where: { issueId: issue.id } }),
      ).toMatchObject({
        state: "awaiting_review",
        recommended: { kind: "fix", repoId: repo.id },
      })
      expect(await shown()).toMatchObject([
        { fix: "ready", issueNumber: issue.number },
      ])
      expect(await test.db.notification.count()).toBe(0)
    })

    it("is not made for a failure that passes within minutes", async () => {
      shows(run(0, "failed"))
      await pass(1)
      expect(await shown()).toMatchObject([{ state: "failing", fix: "soon" }])
      shows(run(0, "failed"), run(4, "running"))
      await pass(12)
      expect(await issues()).toEqual([])
      shows(run(0, "failed"), run(4, "passed"))
      await pass(14)
      expect(await issues()).toEqual([])
      expect(await shown()).toMatchObject([{ state: "passing", fix: null }])
    })

    it("is made all the same when runs never stop coming", async () => {
      shows(run(0, "failed"), run(59, "running"))
      await pass(60)
      await only()
    })

    it("stays one issue, and each new failure adds a line", async () => {
      const issue = await broken()
      await pass(12)
      const before = await lines(issue.id)
      shows(run(0, "failed"), run(13, "failed"))
      await pass(14)
      await pass(16)
      expect((await only()).id).toBe(issue.id)
      expect(await lines(issue.id)).toEqual([
        ...before,
        "Failed again on sha1300 (#12)",
      ])
      const reports = await test.db.report.findMany({
        where: { issueId: issue.id },
      })
      expect(reports).toHaveLength(1)
      expect(reports[0]!.text).toContain("https://github.test/runs/13")
      expect(reports[0]!.text).toContain("sha0000")
    })

    it("closes by itself once it passes, and tells nobody", async () => {
      const issue = await broken()
      shows(run(0, "failed"), run(11, "passed"))
      await pass(12)
      expect(await only()).toMatchObject({
        status: "closed",
        closeReason: "fixed",
      })
      expect((await lines(issue.id)).at(-1)).toBe(
        "Closed by itself: it passes on sha1100 (#12)",
      )
      expect(
        await test.db.verdict.count({ where: { state: "awaiting_review" } }),
      ).toBe(0)
      expect(await test.db.notification.count()).toBe(0)
    })

    it("closes when the workflow is deleted", async () => {
      await broken()
      shows(run(0, "failed", { gone: true }))
      await pass(12)
      expect(await only()).toMatchObject({ status: "closed" })
      expect(await shown()).toEqual([])
    })

    it("goes on in the same issue when it soon fails again", async () => {
      const issue = await broken()
      shows(run(11, "passed"))
      await pass(12)
      shows(run(11, "passed"), run(20, "failed"))
      await pass(30)
      expect(await only()).toMatchObject({
        id: issue.id,
        status: "waiting_review",
        closedAt: null,
      })
      expect(await lines(issue.id)).toContain(
        "Reopened: it fails again on sha2000 (#12)",
      )
    })

    it("is left alone when a person closed it, until it has passed", async () => {
      const issue = await broken()
      await applyDecision(test.db, {
        issueId: issue.id,
        decision: { kind: "close", reason: "wont_fix", reasoning: "" },
        source: "human",
        by,
        now: at(11),
      })
      shows(run(0, "failed"), run(12, "failed"))
      await pass(40)
      expect((await only()).status).toBe("closed")
      expect(await shown()).toMatchObject([{ fix: "closed" }])
      expect(await failing()).toEqual({ failing: 0, settled: 1, checks: [] })
      shows(run(41, "passed"))
      await pass(42)
      shows(run(41, "passed"), run(43, "failed"))
      await pass(60)
      expect(await issues()).toMatchObject([
        { status: "closed" },
        { status: "waiting_review" },
      ])
    })

    describe("once its fix is merged, before it ran again", () => {
      const ci = (minute: number) =>
        run(minute, "passed", { key: "workflow:2", name: "ci" })
      const fixed = async () => {
        const issue = await broken()
        const fix = await approve(issue.id)
        await setRun(fix.id, "merged", { finishedAt: at(11) })
        await test.db.issue.update({
          where: { id: issue.id },
          data: { status: "closed", closeReason: "fixed", closedAt: at(11) },
        })
        return issue
      }

      it("waits for its next run, whatever else passes", async () => {
        const issue = await fixed()
        shows(run(0, "failed"), ci(12))
        for (const minute of [13, 60, 3 * 24 * 60]) await pass(minute)
        expect(await failing()).toEqual({ failing: 0, settled: 1, checks: [] })
        expect(await shown()).toMatchObject([
          {
            name: "release",
            state: "failing",
            fix: "next_run",
            fixedAt: at(11).toISOString(),
            issueNumber: issue.number,
            issueOpen: false,
          },
          { name: "ci", state: "passing" },
        ])
        expect((await only()).status).toBe("closed")
      })

      it("is listed after what still has to be settled", async () => {
        await fixed()
        const other = { key: "workflow:3", name: "z-deploy" }
        shows(run(0, "failed"), run(12, "failed", other))
        await pass(13)
        expect((await shown()).map(({ name }) => name)).toEqual([
          "z-deploy",
          "release",
        ])
      })

      it("is over when that run passes", async () => {
        await fixed()
        shows(run(0, "failed"), run(20, "running"))
        await pass(21)
        expect(await shown()).toMatchObject([
          { fix: "next_run", newerRunning: true },
        ])
        shows(run(0, "failed"), run(20, "passed"))
        await pass(23)
        expect(await shown()).toMatchObject([
          { state: "passing", fix: null, fixedAt: null },
        ])
        expect(await failing()).toMatchObject({ failing: 0, settled: 0 })
        expect((await only()).status).toBe("closed")
      })

      it.each([
        ["a new run fails", run(20, "failed")],
        ["the same run fails again", run(0, "failed", { finishedAt: at(20) })],
      ])("asks again in the same issue when %s", async (_name, again) => {
        const issue = await fixed()
        shows(again)
        for (const minute of [21, 31]) await pass(minute)
        expect(await only()).toMatchObject({
          id: issue.id,
          status: "waiting_review",
        })
        expect(await failing()).toMatchObject({
          failing: 1,
          settled: 0,
          checks: [{ fix: "ready", fixedAt: null, issueOpen: true }],
        })
        expect(
          await test.db.fixRun.count({ where: { issueId: issue.id } }),
        ).toBe(1)
      })
    })

    it("asks nothing while a person holds it, and again after Resume", async () => {
      const issue = await broken()
      await applyDecision(test.db, {
        issueId: issue.id,
        decision: { kind: "hold", reasoning: "" },
        source: "human",
        by,
        now: at(11),
      })
      await pass(12)
      expect((await only()).heldAt).not.toBeNull()
      shows(run(0, "failed"), run(13, "failed"))
      await pass(14)
      expect((await only()).heldAt).not.toBeNull()
      await resumeIssue(test.db, { issueId: issue.id, by, now: at(15) })
      await pass(16)
      expect(await only()).toMatchObject({
        status: "waiting_review",
        heldAt: null,
      })
    })

    it("says so where fixing is off, and suggests it once it is on", async () => {
      const turn = (fixingEnabled: boolean) =>
        test.db.repo.update({ where: { id: repo.id }, data: { fixingEnabled } })
      await turn(false)
      const issue = await broken()
      const waiting = () =>
        test.db.verdict.findFirstOrThrow({ where: { issueId: issue.id } })
      expect(await waiting()).toMatchObject({
        recommended: { kind: "hold" },
        ask: { recommended: { action: "hold" } },
        reasoning: expect.stringContaining("Fixing is off"),
      })
      expect(await shown()).toMatchObject([{ fix: "off" }])
      await turn(true)
      await pass(12)
      expect(await waiting()).toMatchObject({
        recommended: { kind: "fix", repoId: repo.id },
        reasoning: expect.not.stringContaining("Fixing is off"),
      })
    })

    it("is not made while no app uses the repository", async () => {
      await test.db.appRepo.deleteMany({ where: { repoId: repo.id } })
      shows(run(0, "failed"))
      await pass(10)
      expect(await issues()).toEqual([])
      expect(await shown()).toMatchObject([{ fix: "no_app" }])
    })

    it("is not reviewed by the AI and never public", async () => {
      const issue = await broken()
      await test.db.issue.update({
        where: { id: issue.id },
        data: { status: "open" },
      })
      expect(
        (await issuesToReview(test.db, repo.orgId)).map((row) => row.id),
      ).toEqual([])
      const app = await test.db.app.update({
        where: { id: issue.appId },
        data: { portalEnabled: true },
        include: { org: true },
      })
      expect(
        await publicIssue(test.db, app, issue.number, { admin: true }),
      ).toBeNull()
    })

    it("goes to the app linked first where several use the repository", async () => {
      const other = await makeApp(test.db, {
        orgId: repo.orgId,
        name: "Aaa",
        alwaysReviewFixes: true,
      })
      await test.db.appRepo.create({
        data: { appId: other.id, repoId: repo.id, createdAt: at(-9000) },
      })
      const issue = await broken()
      expect(issue).toMatchObject({
        appId: other.id,
        appUndecided: false,
        appRouting: false,
      })
      expect(await shown()).toMatchObject([{ fix: "ready" }])
    })

    it("moves on to another app once its own is archived", async () => {
      const first = await broken()
      await test.db.app.update({
        where: { id: first.appId },
        data: { archivedAt: at(11) },
      })
      // Nobody else uses the repository: it stays where it is.
      await pass(15)
      expect(await issues()).toHaveLength(1)
      const other = await makeApp(test.db, {
        orgId: repo.orgId,
        alwaysReviewFixes: true,
      })
      await test.db.appRepo.create({
        data: { appId: other.id, repoId: repo.id },
      })
      await pass(20)
      await pass(25)
      expect(await issues()).toMatchObject([
        { id: first.id },
        { appId: other.id, status: "waiting_review", appUndecided: false },
      ])
    })
  })

  describe("the fix", () => {
    it("tells the fixer the cause may be a setting, and what it may run again", async () => {
      const issue = await broken()
      const fix = await approve(issue.id)
      expect((await only()).status).toBe("fix_running")
      await fixTick(test.db, at(11))
      expect(await shown()).toMatchObject([{ fix: "running" }])
      const { taskText } = await test.db.fixRun.findUniqueOrThrow({
        where: { id: fix.id },
      })
      expect(taskText).toContain("outside the repository")
      expect(taskText).toContain(
        `gh api -X POST repos/${repo.fullName}/actions/runs/<run id>/rerun-failed-jobs`,
      )
      expect(taskText).toContain("Start no other workflow, release")
      expect(taskText).toContain("\n  KAIDO-WAIT: checks\n")
      expect(taskText).toContain("Workflow: release")
    })

    it("lets a session at work finish before it closes", async () => {
      const issue = await broken()
      const fix = await approve(issue.id)
      await setRun(fix.id, "session_running", { attempts: 1 })
      shows(run(11, "passed"))
      await pass(12)
      expect((await only()).status).toBe("fix_running")
      await setRun(fix.id, "failed")
      await pass(17)
      expect((await only()).status).toBe("closed")
    })

    it("stops a session that waits for a person, and drops a queued one", async () => {
      const issue = await broken()
      const fix = await approve(issue.id)
      await setRun(fix.id, "blocked", { attempts: 1, sessionId: "s-1" })
      shows(run(11, "passed"))
      await pass(12)
      expect((await only()).status).toBe("closed")
      expect(
        await test.db.fixRun.findUniqueOrThrow({ where: { id: fix.id } }),
      ).toMatchObject({ state: "cancelled" })

      shows(run(11, "passed"), run(13, "failed"))
      await pass(30)
      const second = await approve(issue.id)
      shows(run(31, "passed"))
      await pass(32)
      expect((await only()).status).toBe("closed")
      await fixTick(test.db, at(33))
      expect(
        await test.db.fixRun.findUniqueOrThrow({ where: { id: second.id } }),
      ).toMatchObject({ state: "cancelled" })
    })

    it("says when the fix waits for its turn or for the fixer", async () => {
      const issue = await broken()
      const fix = await approve(issue.id)
      expect(await shown()).toMatchObject([{ fix: "queued" }])
      expect((await setPause(test.db, true, "Sam", at(11))).ok).toBe(true)
      expect(await shown()).toMatchObject([{ fix: "paused" }])
      await fixTick(test.db, at(12))
      expect(fakes.fixer.sessions.size).toBe(0)
      // It passes meanwhile: the fix is not left in the queue.
      shows(run(12, "passed"))
      await pass(13)
      expect((await only()).status).toBe("closed")
      expect(
        await test.db.fixRun.findUniqueOrThrow({ where: { id: fix.id } }),
      ).toMatchObject({ state: "cancelled" })
      expect((await setPause(test.db, false, "Sam", at(14))).ok).toBe(true)
    })

    it("counts once while the fixer waits for an answer, and ends with it", async () => {
      const issue = await broken()
      const fix = await approve(issue.id)
      await setRun(fix.id, "paused", {
        attempts: 1,
        sessionId: "s-1",
        abandonReason: "needs_person",
        abandonNote: "Which token?",
      })
      await fixRunSettled(test.db, fix.id)
      await pass(12)
      expect(await shown()).toMatchObject([{ fix: "asked" }])
      expect((await waitingForYou(test.db, repo.orgId)).length).toBe(1)
      expect(
        await test.db.verdict.count({
          where: { issueId: issue.id, state: "awaiting_review" },
        }),
      ).toBe(1)
      shows(run(13, "passed"))
      await pass(14)
      await fixTick(test.db, at(15))
      expect((await only()).status).toBe("closed")
      expect(
        await test.db.fixRun.findUniqueOrThrow({ where: { id: fix.id } }),
      ).toMatchObject({ state: "cancelled" })
    })

    it("comes back to a person when the fix failed", async () => {
      const issue = await broken()
      const fix = await approve(issue.id)
      await setRun(fix.id, "failed")
      await test.db.issue.update({
        where: { id: issue.id },
        data: { status: "open" },
      })
      await pass(12)
      expect((await only()).status).toBe("waiting_review")
      const verdict = await test.db.verdict.findFirstOrThrow({
        where: { issueId: issue.id, state: "awaiting_review" },
      })
      expect(verdict.reasoning).toContain(`Fix run #${fix.number}`)
    })

    it("does not ask while its pull request is open", async () => {
      const issue = await broken()
      const fix = await approve(issue.id)
      await setRun(fix.id, "pr_for_human", {
        prNumber: 40,
        finishedAt: at(11),
      })
      await test.db.issue.update({
        where: { id: issue.id },
        data: { status: "open" },
      })
      const pulls = (items: Prisma.InputJsonValue) =>
        test.db.pullRequestSnapshot.upsert({
          where: { repoId: repo.id },
          create: { repoId: repo.id, items },
          update: { items },
        })
      await pulls([])
      await pass(12)
      expect((await only()).status).toBe("open")
      expect(await shown()).toMatchObject([{ fix: "pull_request" }])
      await pulls([
        {
          number: 40,
          title: "Fix the release",
          author: "sam",
          isBot: false,
          draft: false,
          base: "main",
          head: "fix",
          ownBranch: true,
          headSha: "a",
          headByPerson: true,
          labels: [],
          checks: "running",
          pending: ["test"],
          conflicts: false,
          createdAt: at(11).toISOString(),
        },
      ])
      expect(await shown()).toMatchObject([
        { pull: { number: 40, ready: false, waitsFor: "Waits for test" } },
      ])
      await pulls([])
      // Long after, it is in the list no more: closed without merging.
      await pass(40)
      expect((await only()).status).toBe("waiting_review")
    })
  })

  describe("fixed by itself", () => {
    beforeEach(() =>
      test.db.app.updateMany({ data: { alwaysReviewFixes: false } }),
    )
    const runs = () =>
      test.db.fixRun.findMany({ orderBy: { createdAt: "asc" } })
    const release = run(0, "failed")
    const deploy = (minute: number, state: ForgeBranchRun["state"]) =>
      run(minute, state, { key: "workflow:2", name: "deploy" })
    const pulls = (extra: Prisma.InputJsonObject = {}) => {
      const items = [
        {
          number: 41,
          title: "Repair the release",
          author: "sam",
          isBot: false,
          draft: false,
          base: "main",
          head: "repair",
          ownBranch: true,
          labels: [],
          checks: "running",
          conflicts: false,
          createdAt: at(5).toISOString(),
          ...extra,
        },
      ]
      return test.db.pullRequestSnapshot.upsert({
        where: { repoId: repo.id },
        create: { repoId: repo.id, items },
        update: { items },
      })
    }

    it("starts after half an hour, and asks nobody", async () => {
      shows(release)
      for (const minute of [10, 28]) await pass(minute)
      expect(await issues()).toEqual([])
      expect(await shown()).toMatchObject([{ fix: "soon" }])
      await pass(30)
      const issue = await only()
      expect(issue.status).toBe("fix_running")
      expect(await runs()).toMatchObject([
        { issueId: issue.id, repoId: repo.id, state: "queued" },
      ])
      expect(await waitingForYou(test.db, repo.orgId)).toEqual([])
      await pass(32)
      expect(await runs()).toHaveLength(1)
      await fixTick(test.db, at(33))
      expect((await runs())[0]!.taskText).toContain(
        "First see whether somebody repairs it already",
      )
    })

    describe("where its machines failed to set up", () => {
      const fails = (setup = true) =>
        fakes.forge.failures.set(release.suiteId!, {
          step: "image: Set up job",
          output: "No space left on device",
          setup,
        })
      const task = async () => (await runs())[0]!.taskText

      it("runs it again sooner, and changes no code", async () => {
        fails()
        shows(release)
        await pass(8)
        expect(await runs()).toEqual([])
        await pass(10)
        expect((await only()).status).toBe("fix_running")
        await fixTick(test.db, at(11))
        expect(await task()).toContain("Change no code. First look at the run")
        await pass(12)
        expect(await runs()).toHaveLength(1)
      })

      it("waits for a newer run of a newer commit first", async () => {
        fails()
        shows(run(8, "running"), release)
        await pass(12)
        expect(await issues()).toEqual([])
        shows(run(8, "passed"), release)
        await pass(20)
        expect(await issues()).toEqual([])
      })

      it("gives no such task for any other failure", async () => {
        fails(false)
        shows(release)
        await pass(10)
        expect(await runs()).toEqual([])
        await pass(30)
        await fixTick(test.db, at(31))
        expect(await task()).not.toContain("every failed job failed while")
      })

      it("asks a person once somebody cancelled it", async () => {
        fails()
        shows(release)
        await pass(2)
        shows({ ...release, state: "ignored", cancelled: true })
        await pass(10)
        expect((await only()).status).toBe("waiting_review")
        expect(await runs()).toEqual([])
        const { reasoning } = await test.db.verdict.findFirstOrThrow()
        expect(reasoning).toContain("that was cancelled")
      })

      it("asks first where every fix is approved", async () => {
        await test.db.app.updateMany({ data: { alwaysReviewFixes: true } })
        fails()
        shows(release)
        await pass(10)
        expect(await runs()).toEqual([])
        const { reasoning } = await test.db.verdict.findFirstOrThrow()
        expect(reasoning).toContain("the code is not the cause")
      })
    })

    it("does nothing where it passes before that", async () => {
      shows(release)
      await pass(20)
      shows(release, run(25, "passed"))
      for (const minute of [27, 40]) await pass(minute)
      expect(await issues()).toEqual([])
    })

    it("waits for a newer run, at most an hour", async () => {
      shows(release, run(28, "running"))
      for (const minute of [31, 59]) await pass(minute)
      expect(await issues()).toEqual([])
      await pass(61)
      expect(await runs()).toHaveLength(1)
    })

    it("leaves it to a pull request opened since, for two hours", async () => {
      await pulls()
      shows(release)
      for (const minute of [31, 119]) await pass(minute)
      expect(await issues()).toEqual([])
      await pass(121)
      expect(await runs()).toHaveLength(1)
    })

    it.each<[string, Prisma.InputJsonObject]>([
      ["was there before", { createdAt: at(-5).toISOString() }],
      ["is a bot's", { isBot: true }],
      ["is from a fork", { ownBranch: false }],
      ["goes elsewhere", { base: "topic" }],
      ["was closed", { closed: true }],
    ])("does not wait for a pull request that %s", async (_name, extra) => {
      await pulls(extra)
      shows(release)
      await pass(31)
      expect(await runs()).toHaveLength(1)
    })

    it("has one fix at a time for a repository's main branches", async () => {
      shows(release, deploy(0, "failed"))
      await pass(31)
      const [first] = await runs()
      expect(await runs()).toHaveLength(1)
      await pass(200)
      expect(await runs()).toHaveLength(1)
      // Merged: the next run of the other one says whether it helped.
      await setRun(first!.id, "merged", { finishedAt: at(201) })
      await pass(203)
      expect(await runs()).toHaveLength(1)
      await pass(262)
      expect(await runs()).toHaveLength(2)
    })

    it("asks once its own fix did not help", async () => {
      shows(release)
      await pass(31)
      const [fix] = await runs()
      await setRun(fix!.id, "failed")
      await test.db.issue.updateMany({ data: { status: "open" } })
      for (const minute of [33, 300]) await pass(minute)
      expect((await only()).status).toBe("waiting_review")
      expect(await runs()).toHaveLength(1)
    })

    it("starts again in the same issue when it breaks anew", async () => {
      shows(release)
      await pass(31)
      const [fix] = await runs()
      await setRun(fix!.id, "merged", { createdAt: at(31), finishedAt: at(40) })
      await test.db.issue.updateMany({
        data: { status: "closed", closeReason: "fixed", closedAt: at(40) },
      })
      shows(release, run(41, "passed"))
      await pass(42)
      shows(run(41, "passed"), run(100, "failed"))
      await pass(115)
      expect((await only()).status).toBe("closed")
      await pass(131)
      expect((await only()).status).toBe("fix_running")
      expect(await runs()).toHaveLength(2)
    })

    it("takes up what a person was asked before, unless they decided", async () => {
      const always = (alwaysReviewFixes: boolean) =>
        test.db.app.updateMany({ data: { alwaysReviewFixes } })
      await always(true)
      const issue = await broken()
      await always(false)
      await applyDecision(test.db, {
        issueId: issue.id,
        decision: { kind: "hold", reasoning: "" },
        source: "human",
        by,
        now: at(11),
      })
      await pass(40)
      await resumeIssue(test.db, { issueId: issue.id, by, now: at(41) })
      await pass(42)
      expect((await only()).status).toBe("waiting_review")
      expect(await runs()).toEqual([])
      await test.db.verdict.deleteMany({ where: { source: "human" } })
      await pass(44)
      expect((await only()).status).toBe("fix_running")
      expect(
        await test.db.verdict.count({ where: { state: "awaiting_review" } }),
      ).toBe(0)
    })

    it("asks at once where fixing is off", async () => {
      await test.db.repo.update({
        where: { id: repo.id },
        data: { fixingEnabled: false },
      })
      expect((await broken()).status).toBe("waiting_review")
    })

    it("closes when the fixer finds it fixed, but not as no bug", async () => {
      shows(release)
      await pass(31)
      const [fix] = await runs()
      const ends = (abandonReason: "already_fixed" | "not_a_bug") =>
        setRun(fix!.id, "abandoned", {
          abandonReason,
          abandonNote: "Another change repaired it.",
          finishedAt: at(40),
        }).then(() => fixRunSettled(test.db, fix!.id))
      await ends("not_a_bug")
      expect((await only()).status).toBe("waiting_review")
      await test.db.issue.updateMany({ data: { status: "fix_running" } })
      await ends("already_fixed")
      expect(await only()).toMatchObject({
        status: "closed",
        closeReason: "fixed",
      })
      await pass(50)
      expect(await runs()).toHaveLength(1)
    })
  })
})
