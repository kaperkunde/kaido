import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import {
  fileFixerFinding,
  getFixSetup,
  updateFixSetup,
} from "@/lib/core/actions/fix"
import { closeIssue, getIssue } from "@/lib/core/actions/review"
import { executeAction, type ActionCtx } from "@/lib/core/contracts/action"
import { waitingForYou } from "@/lib/core/issues/waiting"
import { applyDecision } from "@/lib/core/review/execute"
import type { Prisma } from "@/lib/generated/prisma/client"
import { FINDING } from "@/lib/strings/findings"
import { withAsk } from "@/test/ask"
import { createTestDb, type TestDb } from "@/test/db"
import {
  makeAdmin,
  makeApp,
  makeIssue,
  makeOrg,
  makeRepo,
  makeReport,
} from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"

import { readFindings } from "./findings"
import { findingNeedsPerson } from "./origin"
import { queueFixRun } from "./queue"
import { timelineOf } from "./store"
import { tick } from "./tick"

/** A fix that needs a change in another repository. */

const ASKS = withAsk("KAIDO-ABANDON: needs_person\nThe docs come first.")
const wants = (repo: string, wait = true) =>
  [
    `KAIDO-CHANGE: ${repo}`,
    "Title: Describe the new option",
    "Needed: the build checks that it is described.",
    "Change: one paragraph, nothing else.",
    ...(wait ? ["Wait: yes"] : []),
  ].join("\n")

describe("reading a message", () => {
  it("takes the repository it names", () => {
    const { text, told } = readFindings(`${ASKS}\n\n${wants("acme/docs")}`)
    expect(text).toBe(ASKS)
    expect(told).toEqual([
      {
        target: "app",
        repository: "acme/docs",
        title: "Describe the new option",
        body: "Needed: the build checks that it is described.\nChange: one paragraph, nothing else.",
        wait: true,
      },
    ])
  })

  it.each(["", "docs", "acme/docs/x", "https://acme/docs", "../docs"])(
    "takes %j for no repository",
    (name) => expect(readFindings(wants(name)).told).toEqual([]),
  )
})

describe("a change in another repository", () => {
  let test: TestDb
  let fakes: ReturnType<typeof useFakes>
  let now: Date
  let admin: ActionCtx["admin"]

  beforeAll(async () => {
    test = await createTestDb()
    admin = await makeAdmin(test.db)
  })
  afterAll(() => test.close())
  beforeEach(async () => {
    resetOverrides()
    fakes = useFakes()
    now = new Date(Date.now() - 60 * 24 * 60 * 60_000)
    await test.db.organization.deleteMany()
    await test.db.fixerConnection.deleteMany()
    await test.pg.exec("DELETE FROM queue.jobs")
  })

  async function pass(minutes = 1) {
    now = new Date(now.getTime() + minutes * 60_000)
    await tick(test.db, now)
  }

  type RepoData = Partial<Prisma.RepoUncheckedCreateInput>
  /** An app's repository, and the docs, which another app uses. */
  async function setUp(docsData: RepoData = {}, repoData: RepoData = {}) {
    const app = await makeApp(test.db, {
      // A stranger's report starts a fix here.
      orgId: (await makeOrg(test.db, { askUntrusted: false })).id,
    })
    const { orgId } = app
    const other = await makeApp(test.db, { orgId })
    const repo = await makeRepo(test.db, {
      appId: app.id,
      private: true,
      ...repoData,
    })
    const docs = await makeRepo(test.db, {
      orgId,
      appId: other.id,
      private: true,
      ...docsData,
    })
    return { app, other, repo, docs, orgId }
  }
  type At = Awaited<ReturnType<typeof setUp>>

  async function fix(
    at: At,
    report: Partial<Prisma.ReportUncheckedCreateInput> = {
      channel: "api",
      trust: "unverified_email",
    },
  ) {
    const issue = await makeIssue(test.db, {
      appId: at.app.id,
      status: "fix_running",
    })
    await makeReport(test.db, { ...report, issueId: issue.id })
    const queued = await queueFixRun(test.db, {
      issueId: issue.id,
      repoId: at.repo.id,
    })
    if (!queued.ok) throw new Error(queued.message)
    await pass()
    return { issue, id: queued.fixRun.id }
  }

  const read = (id: string) =>
    test.db.fixRun.findUniqueOrThrow({ where: { id } })
  const ctx = (at: At): ActionCtx => ({
    db: test.db,
    admin,
    orgId: at.orgId,
    now,
  })
  const taskOf = async (id: string) =>
    fakes.fixer.sessions.get((await read(id)).sessionId!)!.run
  const finding = (fixRunId: string) =>
    test.db.fixerFinding.findFirstOrThrow({
      where: { fixRunId },
      include: { issue: { include: { reports: true } } },
    })

  async function say(id: string, text: string, branch?: string) {
    now = new Date(now.getTime() + 1000)
    fakes.fixer.set((await read(id)).sessionId!, {
      state: "turn_ended",
      branch,
      lastMessage: { text, at: now.toISOString() },
    })
    await pass()
  }

  /** What the AI issue reviewer's "fix" for the asked change comes to. */
  async function review(at: At, issueId: string, repoId = at.docs.id) {
    const applied = await applyDecision(test.db, {
      issueId,
      source: "ai",
      decision: { kind: "fix", repoId, reasoning: "Clear." },
    })
    expect(applied.ok).toBe(true)
    return test.db.issue.findUniqueOrThrow({
      where: { id: issueId },
      include: { fixRuns: true, verdicts: true },
    })
  }

  const allow = (at: At, repo = at.repo, names = [at.docs.fullName]) =>
    test.db.repo.update({ where: { id: repo.id }, data: { companions: names } })

  it("waits for a yes, is made by a session of its own, and lets the first go on", async () => {
    const at = await setUp()
    const run = await fix(at)
    expect((await taskOf(run.id)).task).toContain("KAIDO-CHANGE: <owner/name")
    await say(run.id, `${ASKS}\n${wants(at.docs.fullName.toUpperCase())}`)
    const { issue } = await finding(run.id)
    expect(issue).toMatchObject({ appId: at.other.id })
    // Others may read the issue: the name is on the finding alone.
    expect(issue!.reports[0]!.text.toLowerCase()).not.toContain(
      at.docs.fullName.toLowerCase(),
    )
    expect(await read(run.id)).toMatchObject({
      state: "queued",
      waitingForIssueId: issue!.id,
    })
    expect(JSON.stringify(timelineOf(await read(run.id)))).toContain(
      "a change in ",
    )

    const held = await review(at, issue!.id)
    expect(held).toMatchObject({ status: "waiting_review", fixRuns: [] })
    expect(held.verdicts[0]!.reasoning).toContain(FINDING.changeApproval)
    expect(
      await executeAction(getIssue, ctx(at), { number: issue!.number }),
    ).toMatchObject({
      filedByFixer: [{ repository: expect.stringMatching(/docs|repo/i) }],
    })

    const yes = await applyDecision(test.db, {
      issueId: issue!.id,
      source: "human",
      by: { userId: admin.id, name: admin.name },
      decision: { kind: "fix", repoId: at.docs.id, reasoning: "" },
    })
    expect(yes.ok).toBe(true)
    await pass()
    const companion = await test.db.fixRun.findFirstOrThrow({
      where: { issueId: issue!.id },
    })
    const given = await taskOf(companion.id)
    expect(given.repo).toBe(at.docs.fullName)
    expect(given.readRepos).toBeUndefined()
    // The first waits for it: it is not to wait for the first.
    expect(given.task).not.toContain("needs this change, and does not wait")
    // The one that asked got nothing.
    expect((await read(run.id)).state).toBe("queued")
    expect((await read(run.id)).reads ?? []).toEqual([])

    await test.db.fixRun.update({
      where: { id: companion.id },
      data: { state: "merged" },
    })
    await test.db.issue.update({
      where: { id: issue!.id },
      data: { status: "closed", closeReason: "fixed", closedAt: now },
    })
    await pass()
    await pass()
    expect(await read(run.id)).toMatchObject({
      state: "session_running",
      repoId: at.repo.id,
      waitingForIssueId: null,
    })
  })

  it.each([
    ["declined", FINDING.closed],
    ["left for too long", FINDING.tooLong],
  ])("goes back to a person when it is %s", async (_, why) => {
    const at = await setUp()
    const run = await fix(at)
    await say(run.id, `${ASKS}\n${wants(at.docs.fullName)}`)
    const { issue } = await finding(run.id)
    await review(at, issue!.id)
    if (why === FINDING.closed) {
      const no = await executeAction(closeIssue, ctx(at), {
        number: issue!.number,
        reason: "wont_fix",
      })
      expect(no.ok).toBe(true)
    }
    await pass(why === FINDING.tooLong ? 15 * 24 * 60 : 1)
    expect((await read(run.id)).state).toBe("paused")
    expect(JSON.stringify((await read(run.id)).timeline)).toContain(why)
    expect(await test.db.fixRun.count({ where: { repoId: at.docs.id } })).toBe(
      0,
    )
  })

  it("goes to the run's own app where that uses the repository too", async () => {
    const at = await setUp()
    await test.db.appRepo.create({
      data: { appId: at.app.id, repoId: at.docs.id },
    })
    const run = await fix(at)
    await say(run.id, `${ASKS}\n${wants(at.docs.fullName)}`)
    expect((await finding(run.id)).issue!.appId).toBe(at.app.id)
  })

  it("is an issue like any other for its own repository", async () => {
    const at = await setUp()
    const run = await fix(at)
    await say(run.id, `${ASKS}\n${wants(at.repo.fullName)}`)
    expect(await finding(run.id)).toMatchObject({
      repository: null,
      issue: { appId: at.app.id },
    })
  })

  describe("approved ahead", () => {
    async function asked(at: At, report?: Parameters<typeof fix>[1]) {
      const run = await fix(at, report)
      await say(run.id, `${ASKS}\n${wants(at.docs.fullName)}`)
      return (await finding(run.id)).issue!
    }

    it("starts without a person, for that repository alone", async () => {
      const at = await setUp()
      await allow(at)
      const issue = await asked(at)
      expect(await review(at, issue.id)).toMatchObject({
        status: "fix_running",
        fixRuns: [{ repoId: at.docs.id }],
      })
      await pass()
      expect(
        await test.db.fixRun.findFirst({ where: { issueId: issue.id } }),
      ).toMatchObject({ state: "session_running" })
    })

    it("still asks for one that is not listed, where a fixer's own issues start", async () => {
      const at = await setUp()
      await test.db.organization.update({
        where: { id: at.orgId },
        data: { fixFindings: true },
      })
      const issue = await asked(at)
      const held = await review(at, issue.id)
      expect(held).toMatchObject({ status: "waiting_review", fixRuns: [] })
      expect(held.verdicts[0]!.reasoning).toContain(FINDING.changeApproval)
      // Also where the issue is about something else the fixer met too.
      const { fixRunId } = await test.db.fixerFinding.findFirstOrThrow({
        where: { issueId: issue.id },
      })
      await test.db.fixerFinding.create({
        data: {
          orgId: at.orgId,
          fixRunId,
          issueId: issue.id,
          target: "app",
          title: "Another",
          body: "So.",
          key: "another",
        },
      })
      expect(await findingNeedsPerson(test.db, issue.id, at.docs.id)).toBe(
        FINDING.changeApproval,
      )
    })

    it("does not start once that was taken back", async () => {
      const at = await setUp()
      await allow(at)
      const issue = await asked(at)
      expect((await review(at, issue.id)).status).toBe("fix_running")
      await allow(at, at.repo, [])
      await pass()
      expect(
        await test.db.issue.findUnique({
          where: { id: issue.id },
          include: { fixRuns: true },
        }),
      ).toMatchObject({
        status: "waiting_review",
        fixRuns: [{ state: "cancelled", sessionId: null }],
      })
    })

    it("does not hold for another repository of that app", async () => {
      const at = await setUp()
      await allow(at)
      const second = await makeRepo(test.db, {
        orgId: at.orgId,
        appId: at.other.id,
        private: true,
      })
      const issue = await asked(at)
      expect(await review(at, issue.id, second.id)).toMatchObject({
        status: "waiting_review",
        fixRuns: [],
      })
    })

    it("does not hold the other way round", async () => {
      const at = await setUp()
      await allow(at, at.docs, [at.repo.fullName])
      const issue = await asked(at)
      expect((await review(at, issue.id)).status).toBe("waiting_review")
    })

    it("still asks where a stranger's report led to it", async () => {
      const at = await setUp()
      await allow(at)
      const issue = await asked(at, { channel: "portal", trust: "anonymous" })
      expect((await review(at, issue.id)).status).toBe("waiting_review")
    })

    it("still asks where the app always does", async () => {
      const at = await setUp()
      await allow(at)
      await test.db.app.update({
        where: { id: at.other.id },
        data: { alwaysReviewFixes: true },
      })
      const issue = await asked(at)
      expect((await review(at, issue.id)).status).toBe("waiting_review")
    })

    it("carries nothing from a private repository to a public one", async () => {
      const at = await setUp({ private: false })
      await allow(at)
      const run = await fix(at)
      await say(run.id, `${ASKS}\n${wants(at.docs.fullName)}`)
      expect(await finding(run.id)).toMatchObject({
        held: "private",
        issueId: null,
      })
      expect((await read(run.id)).state).toBe("paused")
    })
  })

  describe("that stayed on the run", () => {
    it("is filed by a person, which answers the question", async () => {
      const at = await setUp({ private: false })
      const run = await fix(at)
      await say(run.id, `${ASKS}\n${wants(at.docs.fullName)}`)
      const { id } = await finding(run.id)
      const waiting = async () =>
        (await waitingForYou(test.db, at.orgId)).length
      expect(await waiting()).toBe(1)
      const { sessionId } = await read(run.id)
      const filed = await executeAction(fileFixerFinding, ctx(at), {
        findingId: id,
      })
      expect(filed).toMatchObject({ ok: true, runWaits: true })
      const { issueId } = await finding(run.id)
      expect(await read(run.id)).toMatchObject({
        state: "queued",
        sessionId,
        waitingForIssueId: issueId,
        abandonReason: null,
      })
      expect(await waiting()).toBe(0)
      await pass(60)
      expect((await read(run.id)).state).toBe("queued")
      await test.db.issue.update({
        where: { id: issueId! },
        data: { status: "closed", closeReason: "fixed", closedAt: now },
      })
      await pass()
      await pass()
      expect((await read(run.id)).state).toBe("session_running")
      const session = fakes.fixer.sessions.get((await read(run.id)).sessionId!)!
      expect([...session.messages, session.run.task].join("\n")).toContain(
        "The issue you waited for is closed as fixed",
      )
    })

    it("changes nothing for a run that was answered meanwhile", async () => {
      const at = await setUp({ private: false })
      const run = await fix(at)
      await say(run.id, `${ASKS}\n${wants(at.docs.fullName)}`)
      const { id } = await finding(run.id)
      await executeAction(closeIssue, ctx(at), {
        number: run.issue.number,
        reason: "wont_fix",
      })
      expect(
        await executeAction(fileFixerFinding, ctx(at), { findingId: id }),
      ).toMatchObject({ ok: true, runWaits: false })
      expect((await read(run.id)).state).toBe("cancelled")
    })

    it("names a repository Kaido does not fix, until it does", async () => {
      const at = await setUp({ fixingEnabled: false })
      const run = await fix(at)
      await say(run.id, `${ASKS}\n${wants(at.docs.fullName)}`)
      const { id, held } = await finding(run.id)
      expect(held).toBe("no_repo")
      expect((await read(run.id)).state).toBe("paused")
      const file = () =>
        executeAction(fileFixerFinding, ctx(at), { findingId: id })
      expect(await file()).toMatchObject({
        ok: false,
        message: FINDING.held.no_repo,
      })
      await test.db.repo.update({
        where: { id: at.docs.id },
        data: { fixingEnabled: true },
      })
      expect(await file()).toMatchObject({ ok: true, runWaits: true })
    })

    it("never finds one of another organization", async () => {
      const at = await setUp()
      const elsewhere = await setUp()
      const run = await fix(at)
      await say(run.id, `${ASKS}\n${wants(elsewhere.docs.fullName)}`)
      expect((await finding(run.id)).held).toBe("no_repo")
    })
  })

  it("tells the second session of a first one that did not wait", async () => {
    const at = await setUp()
    const run = await fix(at)
    const key = `${at.repo.fullName}:claude/a`
    fakes.forge.branches.add(key)
    fakes.forge.diffs.set(key, {
      files: ["src/a.ts"],
      additions: 1,
      deletions: 0,
    })
    await say(
      run.id,
      `KAIDO-NOTE\nChecked: a test.\n${wants(at.docs.fullName, false)}`,
      "claude/a",
    )
    await pass()
    expect((await read(run.id)).state).toBe("pr_open")
    const { issueId } = await finding(run.id)
    const queued = await queueFixRun(test.db, {
      issueId: issueId!,
      repoId: at.docs.id,
    })
    if (!queued.ok) throw new Error(queued.message)
    await pass()
    expect((await taskOf(queued.fixRun.id)).task).toContain(
      `KAIDO-WAIT: ${run.issue.number} live`,
    )
  })

  it("lets an admin approve linked repositories ahead", async () => {
    const at = await setUp()
    const save = (companions?: string[]) =>
      executeAction(updateFixSetup, ctx(at), {
        repoId: at.repo.id,
        enabled: false,
        strategy: "pr",
        baseBranch: "main",
        ...(companions ? { companions } : {}),
      })
    expect(await save(["acme/unknown"])).toMatchObject({
      ok: false,
      field: "companions",
    })
    const { fullName } = at.docs
    expect(
      await save([fullName.toUpperCase(), fullName, at.repo.fullName]),
    ).toMatchObject({ ok: true })
    expect(await save()).toMatchObject({ ok: true })
    expect(
      await executeAction(getFixSetup, ctx(at), { repoId: at.repo.id }),
    ).toMatchObject({ repos: [{ companions: [fullName] }] })
    expect(await save([])).toMatchObject({ ok: true })
    expect(
      await test.db.repo.findUnique({ where: { id: at.repo.id } }),
    ).toMatchObject({ companions: [] })
  })
})
