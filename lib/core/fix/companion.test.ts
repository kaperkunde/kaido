import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import {
  fileFixerFinding,
  getFixSetup,
  updateFixSetup,
} from "@/lib/core/actions/fix"
import {
  approveSuggestion,
  closeIssue,
  getIssue,
} from "@/lib/core/actions/review"
import { callOf } from "@/lib/core/cards/call"
import { cardOfIssue } from "@/lib/core/cards/read"
import { executeAction, type ActionCtx } from "@/lib/core/contracts/action"
import { waitingForYou } from "@/lib/core/issues/waiting"
import { applyDecision } from "@/lib/core/review/execute"
import type { Prisma } from "@/lib/generated/prisma/client"
import { BUTTON } from "@/lib/strings/cards"
import { FINDING } from "@/lib/strings/findings"
import { withAsk } from "@/test/ask"
import { addFixerComment } from "@/lib/core/fix/comments"
import { textHash } from "@/lib/core/trust/text"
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

import { TASK_CHARS_UNSAID } from "./claude-sessions"
import { goingOnWithout, originRule, readAfter } from "./companion"
import { CONFIDENTIAL_RULE, PRIVATE_WORDS_RULE } from "./confidential"
import { readFindings } from "./findings"
import { pullRequestMerged } from "./hooks"
import { aheadFrom, carriedTrust, findingNeedsPerson } from "./origin"
import { movesTo } from "@/lib/core/issues/move"
import { queueFixRun } from "./queue"
import { restOf } from "./rest"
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

  it("tells what is needed there from what is only found there", () => {
    const found = (wait: boolean) =>
      readFindings(
        wants("acme/docs", wait).replace("KAIDO-CHANGE", "KAIDO-ISSUE"),
      ).told
    expect(found(false)).toMatchObject([
      { target: "app", repository: "acme/docs", aside: true, wait: false },
    ])
    // What it waits for it needs.
    expect(found(true)).toMatchObject([{ repository: "acme/docs", wait: true }])
    expect(found(true)[0]).not.toHaveProperty("aside")
    expect(readFindings(wants("acme/docs")).told[0]).not.toHaveProperty("aside")
    expect(readFindings("KAIDO-ISSUE: ../docs\nTitle: A\nB").told).toEqual([])
  })

  it.each(["", "docs", "acme/docs/x", "https://acme/docs", "../docs"])(
    "takes %j for no repository",
    (name) => expect(readFindings(wants(name)).told).toEqual([]),
  )
})

describe("what a change has to come after", () => {
  it.each([
    ["this fix", { package: null }],
    ["`This fix`.", { package: null }],
    ["@acme/kit", { package: "@acme/kit" }],
    ["`@acme/kit`", { package: "@acme/kit" }],
    ["@acme/kit 2.1.0", { package: "@acme/kit" }],
    ["@acme/kit@2.1.0", { package: "@acme/kit" }],
    ["none", null],
    ["the other pull request", null],
    ["", null],
  ])("reads %j", (said, after) =>
    expect(readAfter(`Needed: it.\nAfter: ${said}\nChange: x.`)).toEqual(after),
  )

  it("says what to wait for, and keeps the ones beside it apart", () => {
    const rule = originRule([
      { number: 4, after: null },
      { number: 5, after: { package: null } },
      { number: 6, after: { package: "@acme/kit" } },
    ])
    expect(rule).toContain("`KAIDO-WAIT: 5 live`")
    expect(rule).toContain("`KAIDO-WAIT: 6 live in @acme/kit`")
    expect(rule).toContain("Kaido issue 4 in another repository of the team")
    expect(rule.split("\n")).toHaveLength(3)
  })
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

  describe("what is only found there", () => {
    async function found(at: At, report?: Parameters<typeof fix>[1]) {
      const run = await fix(at, report)
      const told = wants(at.docs.fullName, false)
      await say(
        run.id,
        `${ASKS}\n${told.replace("KAIDO-CHANGE", "KAIDO-ISSUE")}`,
      )
      return (await finding(run.id)).issue!
    }
    const turnOn = (at: At, fixFindings = true) =>
      test.db.organization.update({
        where: { id: at.orgId },
        data: { fixFindings },
      })

    it("is fixed without a person where the setting is on", async () => {
      const at = await setUp()
      await turnOn(at)
      await test.db.organization.update({
        where: { id: at.orgId },
        data: { askUntrusted: true },
      })
      const issue = await found(at, { channel: "admin", adminId: admin.id })
      expect(await review(at, issue.id)).toMatchObject({
        status: "fix_running",
        fixRuns: [{ repoId: at.docs.id }],
      })
      await pass()
      expect(
        await test.db.fixRun.findFirst({ where: { issueId: issue.id } }),
      ).toMatchObject({ state: "session_running" })
    })

    it("waits where the work began with a stranger", async () => {
      const at = await setUp()
      await turnOn(at)
      const issue = await found(at, { channel: "portal", trust: "anonymous" })
      const held = await review(at, issue.id)
      expect(held).toMatchObject({ status: "waiting_review", fixRuns: [] })
      expect(held.verdicts[0]!.reasoning).toContain(FINDING.origin)
    })

    it("waits for another repository, and where another app of it always asks", async () => {
      const at = await setUp()
      await turnOn(at)
      const issue = await found(at)
      const why = (repoId: string | null) =>
        findingNeedsPerson(test.db, issue.id, repoId)
      expect(await why(at.docs.id)).toBeNull()
      expect(await why(at.repo.id)).toBe(FINDING.elsewhereApproval)
      expect(await why(null)).toBe(FINDING.elsewhereApproval)
      const strict = await makeApp(test.db, {
        orgId: at.orgId,
        alwaysReviewFixes: true,
      })
      await test.db.appRepo.create({
        data: { appId: strict.id, repoId: at.docs.id },
      })
      expect(await why(at.docs.id)).toBe(FINDING.elsewhereApproval)
    })

    it("does not start once the setting is off again", async () => {
      const at = await setUp()
      await turnOn(at)
      const issue = await found(at)
      expect((await review(at, issue.id)).status).toBe("fix_running")
      await turnOn(at, false)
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
  })

  it("files what is only found there, for a person to approve where the setting is off", async () => {
    const at = await setUp()
    // This does not speak for it.
    await allow(at)
    const run = await fix(at)
    const told = wants(at.docs.fullName, false)
    await say(run.id, `${ASKS}\n${told.replace("KAIDO-CHANGE", "KAIDO-ISSUE")}`)
    const { issue, ...row } = await finding(run.id)
    expect(row).toMatchObject({ repository: at.docs.fullName, aside: true })
    expect(issue).toMatchObject({ appId: at.other.id })
    // Whatever becomes of the run, nobody is told that it needs this.
    await test.db.fixRun.update({
      where: { id: run.id },
      data: { state: "pr_open", prNumber: 5 },
    })
    expect(await goingOnWithout(test.db, issue!.id)).toEqual([])
    const held = await review(at, issue!.id)
    expect(held).toMatchObject({ status: "waiting_review", fixRuns: [] })
    expect(held.verdicts[0]!.reasoning).toContain(FINDING.elsewhereOff)

    // Told of again as a change it needs, it is one.
    await test.db.fixRun.update({
      where: { id: run.id },
      data: { state: "session_running", prNumber: null },
    })
    await say(run.id, `${ASKS}\n${told}`)
    expect((await finding(run.id)).aside).toBe(false)
    expect(await findingNeedsPerson(test.db, issue!.id, at.docs.id)).toBeNull()
  })

  describe("with an interface", () => {
    const asks = (repo: string, name: string, after?: string) =>
      [
        `KAIDO-CHANGE: ${repo}`,
        "Title: Describe the new option",
        "Change: one paragraph.",
        ...(after ? [`After: ${after}`] : []),
        "Interface:",
        `  exportAs({ ${name}: "csv" })`,
      ].join("\n")
    /** The first one asked, and is delivered. */
    async function delivered(at: At, after?: string) {
      await allow(at)
      const run = await fix(at)
      await say(run.id, `${ASKS}\n${asks(at.docs.fullName, "format", after)}`)
      await test.db.fixRun.update({
        where: { id: run.id },
        data: { state: "pr_open", prNumber: 5 },
      })
      return { ...run, asked: (await finding(run.id)).issue! }
    }
    async function dependent(at: At, issueId: string) {
      expect((await review(at, issueId)).status).toBe("fix_running")
      // A person has it start beside the first.
      await queueFixRun(test.db, { issueId, repoId: at.docs.id, goOn: true })
      await pass()
      return test.db.fixRun.findFirstOrThrow({ where: { issueId } })
    }
    /** The first one's session says it again, after more work. */
    async function again(id: string, text: string) {
      await test.db.fixRun.update({
        where: { id },
        data: { state: "session_running", prNumber: null },
      })
      await say(id, `${ASKS}\n${text}`)
    }
    const told = async (id: string) =>
      fakes.fixer.sessions
        .get((await read(id)).sessionId!)!
        .messages.filter((text) => text.includes(FINDING.changedWords))

    it("hands it on as it was written, and says what to wait for", async () => {
      const at = await setUp()
      const { issue, asked } = await delivered(at, "@acme/kit")
      const { task } = await taskOf((await dependent(at, asked.id)).id)
      expect(task).toContain('  exportAs({ format: "csv" })')
      expect(task).toContain(
        `\`KAIDO-WAIT: ${issue.number} live in @acme/kit\``,
      )
    })

    it("still waits for the release once the first one is merged", async () => {
      const at = await setUp()
      for (const [after, count] of [
        ["@acme/kit", 1],
        ["this fix", 0],
      ] as const) {
        const { id, issue, asked } = await delivered(at, after)
        await test.db.fixRun.update({
          where: { id },
          data: { state: "merged" },
        })
        await test.db.issue.update({
          where: { id: issue.id },
          data: { status: "closed", closeReason: "fixed", closedAt: now },
        })
        expect(
          (await goingOnWithout(test.db, asked.id)).filter(
            ({ number }) => number === issue.number,
          ),
        ).toHaveLength(count)
      }
    })

    it("gives a fix that starts later the new one", async () => {
      const at = await setUp()
      const { id, asked } = await delivered(at)
      await again(id, asks(at.docs.fullName, "kind"))
      // The pass in this test is long ago, and a change has the real time.
      await test.db.fixerFinding.updateMany({ data: { changedAt: now } })
      const run = await dependent(at, asked.id)
      const { task } = await taskOf(run.id)
      expect(task).toContain('exportAs({ kind: "csv" })')
      expect(task).not.toContain("format:")
      await pass()
      expect(await told(run.id)).toEqual([])
      expect(
        await test.db.activityEntry.count({
          where: {
            issueId: asked.id,
            body: { contains: "changed the interface" },
          },
        }),
      ).toBe(1)
    })

    it("tells a session at work, once, as something to judge", async () => {
      const at = await setUp()
      const { id, asked } = await delivered(at)
      const run = await dependent(at, asked.id)
      await again(id, asks(at.docs.fullName, "kind"))
      await pass()
      await pass()
      const [message, ...more] = await told(run.id)
      expect(more).toEqual([])
      expect(message).toMatch(/<untrusted-[^>]+>[^<]*kind: "csv"/)
    })

    it("keeps what it has when that is only mentioned again", async () => {
      const at = await setUp()
      const { id, asked } = await delivered(at)
      await again(id, wants(at.docs.fullName))
      expect((await finding(id)).body).toContain("format")
      const report = await test.db.report.findFirstOrThrow({
        where: { issueId: asked.id },
      })
      expect(report.text).toContain("format")
    })

    it("passes nothing on that may be private by now", async () => {
      const at = await setUp()
      const { id, asked } = await delivered(at)
      await test.db.repo.update({
        where: { id: at.docs.id },
        data: { private: false },
      })
      await again(id, asks(at.docs.fullName, "kind"))
      expect((await finding(id)).body).toContain("kind")
      expect(
        (
          await test.db.report.findFirstOrThrow({
            where: { issueId: asked.id },
          })
        ).text,
      ).toContain("format")
    })
  })

  it("waits for a filed change and explains an unlinked target itself", async () => {
    const at = await setUp()
    const run = await fix(at)
    const bare = "KAIDO-ABANDON: needs_person\nThe docs come first."
    await say(run.id, `${bare}\n${wants(at.docs.fullName)}`)
    expect(await read(run.id)).toMatchObject({
      state: "queued",
      waitingForIssueId: (await finding(run.id)).issueId,
    })
    const other = await fix(at)
    await say(other.id, `${bare}\n${wants("acme/unknown")}`)
    expect((await read(other.id)).state).toBe("paused")
    expect(
      await cardOfIssue(test.db, at.orgId, other.issue.number, now),
    ).toMatchObject({ summary: expect.stringContaining("not linked") })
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

  describe("for what trusted people asked for", () => {
    const LOGIN = { githubId: "77", login: "dev" }
    const mine = () => ({ channel: "admin", adminId: admin.id }) as const
    async function asked(
      at: At,
      report: Parameters<typeof fix>[1] = mine(),
      wait = true,
    ) {
      await test.db.organization.update({
        where: { id: at.orgId },
        data: { askUntrusted: true },
      })
      const run = await fix(at, report)
      await say(run.id, `${ASKS}\n${wants(at.docs.fullName, wait)}`)
      return { run, issue: (await finding(run.id)).issue! }
    }

    it.each([true, false])(
      "starts without a setting, and says whose approval it has (waited for: %s)",
      async (wait) => {
        const at = await setUp()
        const { run, issue } = await asked(at, mine(), wait)
        expect(
          await executeAction(getIssue, ctx(at), { number: issue.number }),
        ).toMatchObject({
          ok: true,
          carries: {
            names: [admin.name],
            issues: [{ number: run.issue.number, organization: null }],
          },
        })
        expect(await review(at, issue.id)).toMatchObject({
          status: "fix_running",
          fixRuns: [{ repoId: at.docs.id }],
        })
      },
    )

    it("still asks once a stranger has a word in either issue", async () => {
      const at = await setUp()
      const { run, issue } = await asked(at)
      const why = () => findingNeedsPerson(test.db, issue.id, at.docs.id)
      expect(await why()).toBeNull()
      for (const issueId of [issue.id, run.issue.id]) {
        const { id } = await makeReport(test.db, {
          issueId,
          channel: "portal",
          trust: "anonymous",
        })
        expect(await why()).toBe(FINDING.changeApproval)
        await test.db.report.delete({ where: { id } })
      }
    })

    it("still asks in another repository, and where an app always does", async () => {
      const at = await setUp()
      const { issue } = await asked(at)
      expect(await findingNeedsPerson(test.db, issue.id, at.repo.id)).toBe(
        FINDING.changeApproval,
      )
      expect(await findingNeedsPerson(test.db, issue.id, null)).toBe(
        FINDING.changeApproval,
      )
      const strict = await makeApp(test.db, {
        orgId: at.orgId,
        alwaysReviewFixes: true,
      })
      await test.db.appRepo.create({
        data: { appId: strict.id, repoId: at.docs.id },
      })
      expect(await findingNeedsPerson(test.db, issue.id, at.docs.id)).toBe(
        FINDING.changeApproval,
      )
    })

    it("still asks where a person approved a stranger's report", async () => {
      const at = await setUp()
      const { issue } = await asked(at, {
        channel: "portal",
        trust: "anonymous",
      })
      expect(await carriedTrust(test.db, issue.id)).toBeNull()
      expect((await review(at, issue.id)).status).toBe("waiting_review")
    })

    it.each([
      ["every app", true],
      ["the first app alone", false],
    ])("counts who is listed for %s", async (_, everywhere) => {
      const at = await setUp()
      await test.db.trustedRequester.create({
        data: {
          ...LOGIN,
          orgId: at.orgId,
          appId: everywhere ? null : at.app.id,
          confirmedAt: new Date(now.getTime() - 60_000),
          proposedById: admin.id,
          proposedByName: admin.name,
        },
      })
      const text = "Add the option."
      const { issue } = await asked(at, {
        channel: "forge",
        trust: "forge_account",
        text,
        repoId: at.repo.id,
        forgeRef: "issue:3",
        authorId: LOGIN.githubId,
        authorLogin: LOGIN.login,
        vouchedHash: textHash(text),
        openedAt: now,
      })
      expect(await findingNeedsPerson(test.db, issue.id, at.docs.id)).toBe(
        everywhere ? null : FINDING.changeApproval,
      )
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

    it("names the setting that asks, and turns it on with the yes", async () => {
      const at = await setUp()
      const issue = await asked(at)
      await review(at, issue.id)
      const card = await cardOfIssue(test.db, at.orgId, issue.number, now)
      const always = card!.answers.find(
        ({ label }) => label === BUTTON.allowAlways,
      )!
      expect(always.act).toMatchObject({ do: "approve", allowAhead: true })
      const { action, input } = callOf(always.act!)!
      expect(action).toBe(approveSuggestion.name)
      const yes = await executeAction(approveSuggestion, ctx(at), input)
      expect(yes.ok).toBe(true)
      expect(
        await test.db.repo.findUniqueOrThrow({ where: { id: at.repo.id } }),
      ).toMatchObject({ companions: [at.docs.fullName] })
      expect(await findingNeedsPerson(test.db, issue.id, at.docs.id)).toBeNull()
    })

    it("offers no setting where a stranger's report has a person asked", async () => {
      const at = await setUp()
      const issue = await asked(at, { channel: "portal", trust: "anonymous" })
      await review(at, issue.id)
      const card = await cardOfIssue(test.db, at.orgId, issue.number, now)
      expect(card!.answers.map(({ label }) => label)).not.toContain(
        BUTTON.allowAlways,
      )
      const no = await executeAction(approveSuggestion, ctx(at), {
        number: issue.number,
        allowAhead: true,
      })
      expect(no).toMatchObject({ ok: false, code: "CONFLICT" })
      expect(await test.db.fixRun.count({ where: { issueId: issue.id } })).toBe(
        0,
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

    it("keeps what a private repository asks of a public one with the team", async () => {
      const at = await setUp({ private: false })
      await allow(at)
      const run = await fix(at)
      await say(run.id, `${ASKS}\n${wants(at.docs.fullName)}`)
      const { held, issue } = await finding(run.id)
      expect(held).toBeNull()
      expect(issue).toMatchObject({ appId: at.other.id, confidential: true })
      expect(await read(run.id)).toMatchObject({
        state: "queued",
        waitingForIssueId: issue!.id,
      })

      // What a fix pushes there can be read: a person looks first.
      const asks = await review(at, issue!.id)
      expect(asks).toMatchObject({ status: "waiting_review", fixRuns: [] })
      expect(asks.verdicts[0]!.reasoning).toContain(FINDING.privateApproval)
      expect(await aheadFrom(test.db, issue!.id, at.docs.id)).toBeNull()
      const yes = await applyDecision(test.db, {
        issueId: issue!.id,
        source: "human",
        by: { userId: admin.id, name: admin.name },
        decision: { kind: "fix", repoId: at.docs.id, reasoning: "" },
      })
      expect(yes.ok).toBe(true)
      await pass()
      const { id } = await test.db.fixRun.findFirstOrThrow({
        where: { issueId: issue!.id },
      })
      const { task } = await taskOf(id)
      expect(task).toContain(CONFIDENTIAL_RULE)
      expect(task).toContain(PRIVATE_WORDS_RULE)
      expect(task).not.toContain(at.repo.fullName)
    })

    it("joins no issue that others can see with what may be private", async () => {
      const at = await setUp({ private: false })
      const open = await makeIssue(test.db, { appId: at.other.id })
      const first = await fix(at)
      await say(first.id, `${ASKS}\n${wants(at.docs.fullName)}`)
      // A person has read that one since, and shows it.
      const { id } = await finding(first.id)
      await test.db.fixerFinding.update({
        where: { id },
        data: { issueId: open.id },
      })
      const next = await fix(at)
      await say(next.id, `${ASKS}\n${wants(at.docs.fullName)}`)
      const { issue } = await finding(next.id)
      expect(issue).toMatchObject({ confidential: true })
      expect(issue!.id).not.toBe(open.id)
      expect(await test.db.report.count({ where: { issueId: open.id } })).toBe(
        0,
      )
    })

    it("closes the issue whose fix is merged once the rest is filed so", async () => {
      const at = await setUp({ private: false })
      const run = await fix(at)
      await say(run.id, `${ASKS}\n${wants(at.docs.fullName, false)}`)
      expect(
        await restOf(test.db, { ...(await read(run.id)), state: "merged" }),
      ).toBeNull()
    })
  })

  describe("made by the same session", () => {
    /** Triage marked the docs for a change, and the pair is named. */
    async function start(
      at: At,
      {
        marked = true,
        inSession = true,
        report,
        confidential = false,
      }: {
        marked?: boolean
        inSession?: boolean
        report?: Partial<Prisma.ReportUncheckedCreateInput>
        confidential?: boolean
      } = {},
    ) {
      await test.db.repo.update({
        where: { id: at.repo.id },
        data: {
          companions: [at.docs.fullName],
          companionsInSession: inSession,
        },
      })
      fakes.forge.repositories = [at.repo, at.docs].map((repo) => ({
        fullName: repo.fullName,
        private: repo.private === true,
        archived: false,
      }))
      const issue = await makeIssue(test.db, {
        appId: at.app.id,
        status: "fix_running",
        confidential,
      })
      await makeReport(test.db, {
        channel: "api",
        trust: "unverified_email",
        ...report,
        issueId: issue.id,
      })
      const queued = await queueFixRun(test.db, {
        issueId: issue.id,
        repoId: at.repo.id,
      })
      if (!queued.ok) throw new Error(queued.message)
      await test.db.fixRun.update({
        where: { id: queued.fixRun.id },
        data: {
          reads: [
            {
              repo: at.docs.fullName,
              private: at.docs.private,
              given: true,
              ...(marked ? { changes: true } : {}),
            },
          ],
        },
      })
      await pass()
      return {
        issue,
        id: queued.fixRun.id,
        given: await taskOf(queued.fixRun.id),
      }
    }
    const LETS = "The team lets you change"

    it("gets one more branch and pull request there, by that one's setup", async () => {
      const at = await setUp({
        baseBranch: "trunk",
        strategy: "merge_dev",
        targetBranch: "next",
        protectedPaths: ["infra/**"],
        fixerInstructions: "Keep the old API for a year.",
      })
      const { given, issue, id } = await start(at)
      expect(given.readRepos).toEqual([at.docs.fullName])
      const { task } = given
      expect(task).toContain(`${LETS} \`${at.docs.fullName}\` too`)
      expect(task).toContain(
        `from the branch \`trunk\`, push one branch, \`claude/extra-kaido-${issue.number}\`, and open one pull request from it into \`next\``,
      )
      expect(task).toContain("matching: `.github/**`, `infra/**`.")
      expect(task).toContain(
        `For ${at.docs.fullName}:\nKeep the old API for a year.`,
      )
      expect(task).toContain(
        `Never push to any other branch of \`${at.repo.fullName}\`.`,
      )
      expect(JSON.stringify(timelineOf(await read(id)))).toContain(
        `May also change ${at.docs.fullName}`,
      )
    })

    it("only reads it where that is off, or nobody marked it", async () => {
      for (const how of [{ inSession: false }, { marked: false }]) {
        const { given } = await start(await setUp(), how)
        expect(given.readRepos).toHaveLength(1)
        expect(given.task).not.toContain(LETS)
        expect(given.task).toContain("Never push to any other branch.")
      }
    })

    it("only reads it where a person would be asked about the change", async () => {
      const stranger = { channel: "portal", trust: "anonymous" } as const
      expect(
        (await start(await setUp(), { report: stranger })).given.task,
      ).not.toContain(LETS)

      const asks = await setUp()
      await test.db.app.update({
        where: { id: asks.other.id },
        data: { alwaysReviewFixes: true },
      })
      expect((await start(asks)).given.task).not.toContain(LETS)

      // From a private repository into one that others can see.
      const open = await setUp({ private: false })
      expect((await start(open)).given.task).not.toContain(LETS)
    })

    it("only reads it where no pull request of its could be handled there", async () => {
      for (const docs of [
        { fixingEnabled: false },
        { strategy: "branch_only" as const },
      ]) {
        expect((await start(await setUp(docs))).given.task).not.toContain(LETS)
      }
      expect(
        (await start(await setUp(), { confidential: true })).given.task,
      ).not.toContain(LETS)
    })

    it("says that the words were private where the other one is public", async () => {
      const at = await setUp({ private: false }, { private: false })
      const { given } = await start(at)
      expect(given.task).toContain(LETS)
      expect(given.task).toContain("was written in private")
    })

    it("asks for the change where the task has no room for both", async () => {
      fakes.fixer.about = { taskChars: TASK_CHARS_UNSAID }
      const at = await setUp({ fixerInstructions: "d".repeat(18_000) })
      const { given } = await start(at)
      expect(given.readRepos).toEqual([at.docs.fullName])
      expect(given.task).not.toContain(LETS)
      expect(given.task).not.toContain("dddd")
      expect(given.task).toContain("KAIDO-CHANGE: <owner/name")
    })
  })

  describe("that stayed on the run", () => {
    /** Kaido fixes the other repository from now on. */
    const fixes = (at: At) =>
      test.db.repo.update({
        where: { id: at.docs.id },
        data: { fixingEnabled: true },
      })

    it("is filed by a person, which answers the question", async () => {
      const at = await setUp({ fixingEnabled: false })
      const run = await fix(at)
      await say(run.id, `${ASKS}\n${wants(at.docs.fullName)}`)
      await fixes(at)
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

    it("asks a person to read what its session is not sure of", async () => {
      const at = await setUp({ private: false })
      const run = await fix(at)
      await say(
        run.id,
        `${ASKS}\n${wants(at.docs.fullName)}\nUnsure: yes, a name`,
      )
      const { id, held, body } = await finding(run.id)
      expect(held).toBe("private")
      expect(body).not.toContain("Unsure")
      expect(
        await cardOfIssue(test.db, at.orgId, run.issue.number, now),
      ).toMatchObject({
        question: FINDING.separateQuestion,
        quote: { text: expect.stringContaining(body) },
        answers: [{ act: { do: "file", findingId: id } }],
      })
      expect(
        await executeAction(fileFixerFinding, ctx(at), { findingId: id }),
      ).toMatchObject({ ok: true, runWaits: true, closed: false })
    })

    it("changes nothing for a run that was answered meanwhile", async () => {
      const at = await setUp({ fixingEnabled: false })
      const run = await fix(at)
      await say(run.id, `${ASKS}\n${wants(at.docs.fullName)}`)
      await fixes(at)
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

    it("can enable fixing and file a dependency without moving the original", async () => {
      const at = await setUp({ fixingEnabled: false })
      const run = await fix(at)
      await say(run.id, `${ASKS}\n${wants(at.docs.fullName)}`)
      const { id } = await finding(run.id)
      const input = { findingId: id, enableRepoId: at.docs.id }
      expect(
        await cardOfIssue(test.db, at.orgId, run.issue.number, now),
      ).toMatchObject({ answers: [{ act: { do: "file", ...input } }] })
      expect(
        await executeAction(fileFixerFinding, ctx(at), input),
      ).toMatchObject({ ok: true, runWaits: true })
    })

    it("files it when it is asked for again once fixing is on", async () => {
      const at = await setUp({ fixingEnabled: false })
      const run = await fix(at)
      await say(run.id, `${ASKS}\n${wants(at.docs.fullName)}`)
      expect(await finding(run.id)).toMatchObject({ held: "no_repo" })
      await test.db.repo.update({
        where: { id: at.docs.id },
        data: { fixingEnabled: true },
      })
      await addFixerComment(test.db, {
        issueId: run.issue.id,
        body: "It is on now.",
        by: { userId: null, name: "Ada" },
        now,
      })
      await pass()
      await say(run.id, `${ASKS}\n${wants(at.docs.fullName)}`)
      expect((await finding(run.id)).issueId).not.toBeNull()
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
    const second = queued.fixRun.id
    // One after the other: it does not start before the first is merged.
    for (let n = 0; n < 3; n++) await pass()
    expect(await read(second)).toMatchObject({
      state: "queued",
      sessionId: null,
      waitingForIssueId: run.issue.id,
    })
    await pullRequestMerged(test.db, {
      repoId: at.repo.id,
      prNumber: (await read(run.id)).prNumber!,
    })
    await pass()
    expect(await read(second)).toMatchObject({
      state: "session_running",
      waitingForIssueId: null,
      waitingSince: null,
    })
  })

  it("starts beside the first one when a person says so", async () => {
    const at = await setUp()
    const run = await fix(at)
    await say(
      run.id,
      `KAIDO-NOTE\nChecked: a test.\n${wants(at.docs.fullName, false)}`,
    )
    await test.db.fixRun.update({
      where: { id: run.id },
      data: { state: "pr_open", prNumber: 5 },
    })
    const { issueId } = await finding(run.id)
    const start = () =>
      queueFixRun(test.db, {
        issueId: issueId!,
        repoId: at.docs.id,
        by: "Ada",
        goOn: true,
      })
    const queued = await start()
    if (!queued.ok) throw new Error(queued.message)
    expect(queued.fixRun.waitingForIssueId).toBe(run.issue.id)
    await start()
    await pass()
    expect((await taskOf(queued.fixRun.id)).task).toContain(
      `KAIDO-WAIT: ${run.issue.number} live`,
    )
  })

  describe("that several apps use", () => {
    const link = (appId: string, repoId: string, createdAt?: Date) =>
      test.db.appRepo.create({ data: { appId, repoId, createdAt } })
    const by = { minutes: (n: number) => new Date(Date.now() - n * 60_000) }

    it("stays with the app it came from", async () => {
      const at = await setUp()
      await link(at.app.id, at.docs.id)
      const run = await fix(at)
      await say(run.id, `${ASKS}\n${wants(at.docs.fullName)}`)
      expect(await finding(run.id)).toMatchObject({
        held: null,
        issue: { appId: at.app.id },
      })
    })

    it("goes to the one linked first where that one does not use it", async () => {
      const at = await setUp()
      const third = await makeApp(test.db, { orgId: at.orgId, name: "Zzz" })
      await link(third.id, at.docs.id, by.minutes(60))
      const run = await fix(at)
      expect(await movesTo(test.db, run.issue, at.docs.id)).toMatchObject({
        appId: third.id,
      })
      await say(run.id, `${ASKS}\n${wants(at.docs.fullName)}`)
      expect(await finding(run.id)).toMatchObject({
        held: null,
        issue: { appId: third.id },
      })
    })

    it("is one issue where fixes of two apps ask for the same", async () => {
      const at = await setUp()
      await link(at.app.id, at.docs.id)
      const first = await fix(at)
      await say(first.id, `${ASKS}\n${wants(at.docs.fullName)}`)
      const { issueId } = await finding(first.id)

      const theirs = await makeRepo(test.db, {
        orgId: at.orgId,
        appId: at.other.id,
        private: true,
      })
      const second = await fix({ ...at, app: at.other, repo: theirs })
      await say(second.id, `${ASKS}\n${wants(at.docs.fullName)}`)
      expect((await finding(second.id)).issueId).toBe(issueId)

      // Solved, the next one is its own app's again.
      await test.db.issue.update({
        where: { id: issueId! },
        data: { status: "closed", closeReason: "fixed", closedAt: now },
      })
      const third = await fix({ ...at, app: at.other, repo: theirs })
      await say(third.id, `${ASKS}\n${wants(at.docs.fullName)}`)
      expect((await finding(third.id)).issue?.appId).toBe(at.other.id)
    })
  })

  describe("in a repository of the same app", () => {
    const LETS = "The team lets you change"
    /** The app uses the docs too. Nobody marked them for a change. */
    async function start(
      docs: RepoData = {},
      repo: RepoData = {},
      report?: Parameters<typeof fix>[1],
      more?: (at: At) => Promise<unknown>,
      inSession = true,
    ) {
      const at = await setUp(docs, repo)
      await test.db.appRepo.create({
        data: { appId: at.app.id, repoId: at.docs.id },
      })
      fakes.forge.repositories = [at.repo, at.docs].map((one) => ({
        fullName: one.fullName,
        private: one.private === true,
        archived: false,
      }))
      await test.db.repo.update({
        where: { id: at.repo.id },
        data: {
          companions: [at.docs.fullName],
          companionsInSession: inSession,
        },
      })
      await more?.(at)
      const { id } = await fix(at, report)
      return { at, id, given: await taskOf(id) }
    }

    it.each([
      ["private", true],
      ["public", false],
    ])("starts with it and may change it, both %s", async (_, hidden) => {
      const { at, given, id } = await start(
        { private: hidden, baseBranch: "trunk" },
        { private: hidden },
      )
      expect(given.readRepos).toEqual([at.docs.fullName])
      expect(given.task).toContain(`${LETS} \`${at.docs.fullName}\` too`)
      expect(given.task).toContain("from the branch `trunk`")
      expect(JSON.stringify(timelineOf(await read(id)))).toContain(
        `May also change ${at.docs.fullName}`,
      )
    })

    it("asks for the change there, unless an admin has one session do both", async () => {
      const { at, given } = await start({}, {}, undefined, undefined, false)
      expect(given.readRepos).toEqual([at.docs.fullName])
      expect(given.task).not.toContain(LETS)
      expect(given.task).toContain("KAIDO-CHANGE: <owner/name")
    })

    it.each([
      ["starts without a person or a setting", "fix_running", undefined, false],
      [
        "waits for one where a stranger asked",
        "waiting_review",
        { channel: "portal", trust: "anonymous" } as const,
        false,
      ],
      [
        "waits for one where another app asks",
        "waiting_review",
        undefined,
        true,
      ],
    ])("asked for, it %s", async (_, status, report, others) => {
      const { at, id } = await start({}, {}, report, async (one) => {
        await test.db.repo.update({
          where: { id: one.repo.id },
          data: { companions: [], companionsInSession: false },
        })
        await test.db.app.update({
          where: { id: one.other.id },
          data: { alwaysReviewFixes: others },
        })
      })
      await say(id, `${ASKS}\n${wants(at.docs.fullName)}`)
      const { issue } = await finding(id)
      expect((await review(at, issue!.id)).status).toBe(status)
    })

    it("only reads it where a stranger asked", async () => {
      const stranger = { channel: "portal", trust: "anonymous" } as const
      const { at, given } = await start(
        { private: false },
        { private: false },
        stranger,
      )
      // Not attached either: it could be pushed to.
      expect(given.readRepos).toBeUndefined()
      expect(given.task).toContain(`\`${at.docs.fullName}\` (public)`)
      expect(given.task).not.toContain(LETS)
    })

    it("only reads a public one from a private one", async () => {
      const { at, given } = await start({ private: false })
      expect(given.readRepos).toBeUndefined()
      expect(given.task).toContain(`\`${at.docs.fullName}\` (public)`)
      expect(given.task).not.toContain(LETS)
    })

    it("goes without a private one beside a public one", async () => {
      const { at, given } = await start({}, { private: false })
      expect(given.readRepos).toBeUndefined()
      expect(given.task).not.toContain(at.docs.fullName)
    })

    it("leaves that out where it takes room from the rest", async () => {
      fakes.fixer.about = { taskChars: TASK_CHARS_UNSAID }
      const { at, given } = await start({}, {}, undefined, (one) =>
        test.db.repo.update({
          where: { id: one.docs.id },
          data: { fixerInstructions: "d".repeat(12_000) },
        }),
      )
      expect(given.readRepos).toEqual([at.docs.fullName])
      expect(given.task).not.toContain(LETS)
      expect(given.task).toContain("KAIDO-CHANGE: <owner/name")
    })
  })

  it("keeps a pair's own session off without a repository listed", async () => {
    const at = await setUp()
    const save = (input: object) =>
      executeAction(updateFixSetup, ctx(at), {
        repoId: at.repo.id,
        enabled: false,
        strategy: "pr",
        baseBranch: "main",
        ...input,
      })
    const setup = () =>
      executeAction(getFixSetup, ctx(at), { repoId: at.repo.id })
    const is = (on: boolean) => ({ repos: [{ companionsInSession: on }] })
    expect(await setup()).toMatchObject(is(false))
    await save({ companionsInSession: true })
    expect(await setup()).toMatchObject(is(false))
    await save({ companions: [at.docs.fullName], companionsInSession: true })
    expect(await setup()).toMatchObject(is(true))
    await save({})
    expect(await setup()).toMatchObject(is(true))
    await save({ companions: [] })
    expect(await setup()).toMatchObject(is(false))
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
