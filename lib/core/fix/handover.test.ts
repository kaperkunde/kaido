import { cardOfIssue } from "@/lib/core/cards/read"
import { moveToRepository } from "@/lib/core/actions/chat"
import { BUTTON, QUESTION } from "@/lib/strings/cards"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { approveSuggestion } from "@/lib/core/actions/review"
import { executeAction, type ActionCtx } from "@/lib/core/contracts/action"
import { applyDecision } from "@/lib/core/review/execute"
import type { Prisma } from "@/lib/generated/prisma/client"
import { FINDING, HANDOVER } from "@/lib/strings/findings"
import { ABANDON } from "@/lib/strings/fix"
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

import { addFixerComment } from "./comments"
import { readFindings } from "./findings"
import { queueFixRun } from "./queue"
import { tick } from "./tick"

/** An issue whose session finds that it belongs in another repository. */

const ASKS = withAsk("KAIDO-ABANDON: needs_person\nNothing here draws it.")
const gives = (repo: string) =>
  [
    `KAIDO-CHANGE: ${repo}`,
    "Title: Draw the button in the kit",
    "Needed: the button comes from there.",
    "Change: its colour, nothing else.",
    "Whole: yes",
  ].join("\n")

describe("an issue that belongs in another repository", () => {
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

  async function pass() {
    now = new Date(now.getTime() + 60_000)
    await tick(test.db, now)
  }

  /** An app with two repositories, and one that only another app uses. */
  async function setUp(
    listed: boolean,
    kitData: Partial<Prisma.RepoUncheckedCreateInput> = {},
  ) {
    const app = await makeApp(test.db, {
      // A stranger's report starts a fix here.
      orgId: (await makeOrg(test.db, { askUntrusted: false })).id,
    })
    const { orgId } = app
    const other = await makeApp(test.db, { orgId })
    const of = (appId: string, data = {}) =>
      makeRepo(test.db, { orgId, appId, private: true, ...data })
    const repo = await of(app.id)
    const kit = await of(app.id, kitData)
    const far = await of(other.id)
    if (listed) {
      await test.db.repo.update({
        where: { id: repo.id },
        data: { companions: [kit.fullName, far.fullName] },
      })
    }
    return { app, other, repo, kit, far, orgId }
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
  const issueOf = (id: string) =>
    test.db.issue.findUniqueOrThrow({
      where: { id },
      include: {
        fixRuns: { orderBy: { number: "asc" } },
        verdicts: { where: { state: "awaiting_review" } },
        activity: true,
      },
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

  /** Another app that uses the kit wants to approve every fix. */
  async function othersAsk(at: At) {
    await test.db.appRepo.create({
      data: { appId: at.other.id, repoId: at.kit.id },
    })
    await test.db.app.update({
      where: { id: at.other.id },
      data: { alwaysReviewFixes: true },
    })
  }

  it("is read only with a repository", () => {
    expect(readFindings(gives("acme/kit")).told).toMatchObject([
      { repository: "acme/kit", whole: true, wait: true },
    ])
    const other = gives("x").replace("KAIDO-CHANGE: x", "KAIDO-ISSUE: app")
    expect(readFindings(other).told[0]).not.toHaveProperty("whole")
  })

  it("waits for a yes, and then the same issue is fixed there", async () => {
    const at = await setUp(false)
    await othersAsk(at)
    const run = await fix(at)
    expect(
      fakes.fixer.sessions.get((await read(run.id)).sessionId!)!.run.task,
    ).toContain("`Whole: yes`")
    await say(run.id, `${ASKS}\n${gives(at.kit.fullName)}`)

    expect(await read(run.id)).toMatchObject({
      state: "abandoned",
      outcome: HANDOVER.ended(at.kit.fullName),
    })
    const held = await issueOf(run.issue.id)
    expect(held).toMatchObject({
      status: "waiting_review",
      fixRuns: [{ id: run.id }],
      verdicts: [{ recommended: { kind: "fix", repoId: at.kit.id } }],
    })
    const { reasoning } = held.verdicts[0]!
    expect(reasoning).toContain(HANDOVER.approval)
    expect(reasoning).toContain("the button comes from there")
    expect(reasoning).not.toContain("KAIDO-")
    // It is no second issue.
    expect(await test.db.issue.count()).toBe(1)
    expect(await test.db.fixerFinding.count()).toBe(0)

    const yes = await executeAction(
      approveSuggestion,
      { db: test.db, admin, orgId: at.orgId, now },
      { number: run.issue.number },
    )
    expect(yes.ok).toBe(true)
    await pass()
    const { fixRuns, status } = await issueOf(run.issue.id)
    expect(status).toBe("fix_running")
    expect(fixRuns[1]).toMatchObject({
      repoId: at.kit.id,
      state: "session_running",
    })
    const given = fakes.fixer.sessions.get(fixRuns[1]!.sessionId!)!.run
    expect(given.repo).toBe(at.kit.fullName)
    expect(given.task).toContain("Change: its colour, nothing else.")
  })

  it.each([
    ["an admin listed the repository", true],
    ["only its own app uses the repository", false],
  ])("starts without a person where %s", async (_, listed) => {
    const at = await setUp(listed)
    if (listed) await othersAsk(at)
    const run = await fix(at)
    await say(run.id, `${ASKS}\n${gives(at.kit.fullName)}`)
    const issue = await issueOf(run.issue.id)
    expect(issue).toMatchObject({ status: "fix_running", verdicts: [] })
    expect(issue.fixRuns[1]).toMatchObject({ repoId: at.kit.id })
    await pass()
    expect((await read(issue.fixRuns[1]!.id)).state).toBe("session_running")
  })

  it.each<
    [
      string,
      Parameters<typeof fix>[1],
      Partial<Prisma.RepoUncheckedCreateInput>,
    ]
  >([
    ["a stranger reported it", { channel: "portal", trust: "anonymous" }, {}],
    ["something private could come along", undefined, { private: false }],
  ])("still asks where %s", async (_, report, kit) => {
    const at = await setUp(true, kit)
    const run = await fix(at, report)
    await say(run.id, `${ASKS}\n${gives(at.kit.fullName)}`)
    expect(await issueOf(run.issue.id)).toMatchObject({
      status: "waiting_review",
      fixRuns: [{ id: run.id }],
    })
  })

  it("does not start once the listing was taken back", async () => {
    const at = await setUp(true)
    await othersAsk(at)
    const run = await fix(at)
    // The other repository's queue is looked at a pass later.
    await test.db.repo.update({
      where: { id: at.kit.id },
      data: { parallelFixes: 1 },
    })
    const busy = await makeIssue(test.db, { appId: at.app.id })
    await makeReport(test.db, { issueId: busy.id })
    await queueFixRun(test.db, { issueId: busy.id, repoId: at.kit.id })
    await pass()
    await say(run.id, `${ASKS}\n${gives(at.kit.fullName)}`)
    const second = (await issueOf(run.issue.id)).fixRuns[1]!
    expect(second.state).toBe("queued")
    await test.db.repo.update({
      where: { id: at.repo.id },
      data: { companions: [] },
    })
    await test.db.fixRun.updateMany({
      where: { issueId: busy.id },
      data: { state: "cancelled" },
    })
    await pass()
    expect(await read(second.id)).toMatchObject({
      state: "cancelled",
      sessionId: null,
    })
    expect((await issueOf(run.issue.id)).status).toBe("waiting_review")
  })

  it("is not sent back to a repository that had it", async () => {
    const at = await setUp(true)
    await test.db.repo.update({
      where: { id: at.kit.id },
      data: { companions: [at.repo.fullName] },
    })
    const run = await fix(at)
    await say(run.id, `${ASKS}\n${gives(at.kit.fullName)}`)
    await pass()
    const second = (await issueOf(run.issue.id)).fixRuns[1]!
    await say(second.id, `${ASKS}\n${gives(at.repo.fullName)}`)
    const back = await read(second.id)
    expect(back.state).toBe("paused")
    expect(back.abandonNote).toContain("its colour, nothing else")
    expect(await issueOf(run.issue.id)).toMatchObject({
      status: "waiting_review",
      fixRuns: [{}, {}],
    })
  })

  describe("where fixes merge by themselves", () => {
    const merging = async () => {
      const at = await setUp(true)
      await test.db.repo.updateMany({
        where: { id: { in: [at.repo.id, at.kit.id] } },
        data: { strategy: "merge_dev", targetBranch: "dev" },
      })
      return at
    }

    it("merges there too, as nobody was asked anything", async () => {
      const at = await merging()
      const run = await fix(at)
      await say(run.id, `${ASKS}\n${gives(at.kit.fullName)}`)
      const second = (await issueOf(run.issue.id)).fixRuns[1]!
      expect(second).toMatchObject({ repoId: at.kit.id, strategy: "merge_dev" })
      expect(JSON.stringify(second.timeline)).not.toContain(ABANDON.unanswered)
    })

    it("asks for a look where a question before it has no answer", async () => {
      const at = await merging()
      const run = await fix(at)
      await say(run.id, ASKS)
      expect((await read(run.id)).state).toBe("paused")
      // Triage has no say after the fixer: an issue from before it was so.
      await test.db.issue.update({
        where: { id: run.issue.id },
        data: { fixerSince: null },
      })
      const again = await applyDecision(
        test.db,
        {
          issueId: run.issue.id,
          source: "ai",
          decision: { kind: "fix", repoId: at.repo.id, reasoning: "" },
          now,
        },
        { replaceAwaiting: true },
      )
      if (!again.ok) throw new Error(again.message)
      await pass()
      const second = (await issueOf(run.issue.id)).fixRuns.at(-1)!
      expect(second.id).not.toBe(run.id)
      await say(second.id, `${ASKS}\n${gives(at.kit.fullName)}`)
      expect((await issueOf(run.issue.id)).fixRuns.at(-1)).toMatchObject({
        repoId: at.kit.id,
        strategy: "pr",
      })
    })
  })

  it.each([
    ["names the branch it pushed to", true],
    ["names no branch that is not there", false],
  ])("%s", async (_, pushed) => {
    const at = await setUp(true)
    const run = await fix(at)
    const branch = "claude/half"
    if (pushed) fakes.forge.branches.add(`${at.repo.fullName}:${branch}`)
    await say(run.id, `${ASKS}\n${gives(at.kit.fullName)}`, branch)
    const ended = await read(run.id)
    expect(ended).toMatchObject({
      state: "abandoned",
      branch: pushed ? branch : null,
    })
    expect(JSON.stringify(ended.timeline).includes(HANDOVER.left(branch))).toBe(
      pushed,
    )
  })

  it.each(["kit", "far"] as const)(
    "requires explicit approval before enabling %s",
    async (key) => {
      const at = await setUp(true)
      const target = at[key]
      await test.db.repo.update({
        where: { id: target.id },
        data: { fixingEnabled: false },
      })
      const run = await fix(at)
      await test.db.issue.update({
        where: { id: run.issue.id },
        data: { title: "A missing button" },
      })
      await say(run.id, `${ASKS}\n${gives(target.fullName)}`)
      const card = await cardOfIssue(test.db, at.orgId, run.issue.number, now)
      expect(card).toMatchObject({
        summary: expect.stringContaining("Fixing is off"),
        answers: [{ act: { do: "approve", enableRepoId: target.id } }],
      })
      const act = card!.answers[0]!.act!
      if (act.do !== "approve") throw Error()
      const ctx = { db: test.db, admin, orgId: at.orgId, now }
      const input = {
        number: run.issue.number,
        recommendation: act.recommendation!,
        enableRepoId: target.id,
        acceptPublic: act.acceptPublic,
      }
      expect(
        await executeAction(approveSuggestion, ctx, {
          ...input,
          recommendation: "old",
        }),
      ).toMatchObject({
        ok: true,
        changed: { recommendation: input.recommendation },
      })
      for (const wrong of [
        { ...input, recommendation: undefined },
        { ...input, enableRepoId: at.repo.id },
      ]) {
        expect(
          await executeAction(approveSuggestion, ctx, wrong),
        ).toMatchObject({ ok: false, code: "CONFLICT" })
      }
      expect(
        (await test.db.repo.findUniqueOrThrow({ where: { id: target.id } }))
          .fixingEnabled,
      ).toBe(false)
      expect(await executeAction(approveSuggestion, ctx, input)).toMatchObject({
        ok: true,
      })
      await pass()
      expect((await read(run.id)).state).toBe("cancelled")
      expect(await test.db.fixRun.count({ where: { repoId: target.id } })).toBe(
        1,
      )
      // Pressed twice.
      await executeAction(approveSuggestion, ctx, input)
      expect(await test.db.fixRun.count({ where: { repoId: target.id } })).toBe(
        1,
      )
    },
  )

  it.each(["kit", "far"] as const)(
    "asks only for the move once fixing is on for %s",
    async (key) => {
      const at = await setUp(true)
      const target = at[key]
      const turn = (fixingEnabled: boolean) =>
        test.db.repo.update({
          where: { id: target.id },
          data: { fixingEnabled },
        })
      await turn(false)
      const run = await fix(at)
      await say(run.id, `${ASKS}\n${gives(target.fullName)}`)
      await turn(true)
      const card = await cardOfIssue(test.db, at.orgId, run.issue.number, now)
      expect(card!.summary).not.toContain("Fixing is off")
      expect(card!.question).not.toContain("Turn on fixing")
      const act = card!.answers[0]!.act!
      if (act.do !== "approve") throw Error()
      expect(act.enableRepoId).toBeUndefined()
    },
  )

  it("tells a session that goes on why its issue did not move", async () => {
    const at = await setUp(true)
    await test.db.repo.update({
      where: { id: at.kit.id },
      data: { fixingEnabled: false },
    })
    const run = await fix(at)
    await say(run.id, `${ASKS}\n${gives(at.kit.fullName)}`)
    await addFixerComment(test.db, {
      issueId: run.issue.id,
      body: "Try it here.",
      by: { userId: null, name: "Ada" },
      now,
    })
    await pass()
    const { sessionId } = await read(run.id)
    expect(fakes.fixer.sessions.get(sessionId!)!.messages.at(-1)).toContain(
      FINDING.off(at.kit.fullName),
    )
  })

  it("keeps fixing off when the configured base branch is missing", async () => {
    const at = await setUp(false, {
      fixingEnabled: false,
      baseBranch: "missing",
    })
    const run = await fix(at)
    await say(run.id, `${ASKS}\n${gives(at.kit.fullName)}`)
    const card = await cardOfIssue(test.db, at.orgId, run.issue.number, now)
    const act = card!.answers[0]!.act!
    if (act.do !== "approve") throw Error()
    expect(
      await executeAction(
        approveSuggestion,
        { db: test.db, admin, orgId: at.orgId, now },
        {
          number: run.issue.number,
          recommendation: act.recommendation!,
          enableRepoId: at.kit.id,
        },
      ),
    ).toMatchObject({ ok: false, message: expect.stringContaining("missing") })
    expect(
      (await test.db.repo.findUniqueOrThrow({ where: { id: at.kit.id } }))
        .fixingEnabled,
    ).toBe(false)
    expect((await read(run.id)).state).toBe("paused")
  })

  it("explains a forge that cannot run fixes", async () => {
    const at = await setUp(false, { fixingEnabled: false })
    await test.db.forgeConnection.update({
      where: { id: at.kit.connectionId },
      data: { provider: "forgejo" },
    })
    const run = await fix(at)
    await say(run.id, `${ASKS}\n${gives(at.kit.fullName)}`)
    expect(
      await cardOfIssue(test.db, at.orgId, run.issue.number, now),
    ).toMatchObject({
      summary: expect.stringContaining("Forgejo"),
      answers: [{ act: { do: "hold" } }],
    })
  })

  it("explains an unknown destination", async () => {
    const at = await setUp(false)
    const run = await fix(at)
    await say(run.id, `${ASKS}\n${gives("acme/unknown")}`)
    expect(
      await cardOfIssue(test.db, at.orgId, run.issue.number, now),
    ).toMatchObject({
      summary: expect.stringContaining("not linked"),
      answers: [{ act: { do: "hold" } }],
    })
  })

  it("moves there after a yes, where only another app uses it", async () => {
    const at = await setUp(true)
    const run = await fix(at)
    await test.db.issue.update({
      where: { id: run.issue.id },
      data: { title: "The button has the wrong colour" },
    })
    await say(run.id, `${ASKS}\n${gives(at.far.fullName)}`)
    expect(await test.db.fixerFinding.count()).toBe(0)
    expect((await read(run.id)).state).toBe("paused")
    const held = await issueOf(run.issue.id)
    expect(held).toMatchObject({
      status: "waiting_review",
      verdicts: [{ recommended: { kind: "fix", repoId: at.far.id } }],
    })
    const { name } = await test.db.app.findUniqueOrThrow({
      where: { id: at.other.id },
    })
    const card = await cardOfIssue(test.db, at.orgId, run.issue.number, now)
    expect(card).toMatchObject({
      question: QUESTION.move(name),
      answers: [{ label: BUTTON.move(name), act: { do: "move" } }],
    })

    const yes = await executeAction(
      moveToRepository,
      { db: test.db, admin, orgId: at.orgId, now },
      { number: run.issue.number, repoId: at.far.id },
    )
    // Its reporter is this app's: what they wrote stays, and it waits.
    expect(yes).toMatchObject({ ok: true, app: name, copied: true })
    await pass()
    expect((await read(run.id)).state).toBe("cancelled")
    const there = await test.db.issue.findFirstOrThrow({
      where: { appId: at.other.id },
      include: { fixRuns: true, reports: true },
    })
    expect(there).toMatchObject({
      status: "fix_running",
      fixRuns: [{ repoId: at.far.id }],
      reports: [{ text: "The button has the wrong colour" }],
    })
    const waits = await cardOfIssue(test.db, at.orgId, run.issue.number, now)
    expect(waits).toMatchObject({ state: { state: "waiting" }, question: null })
  })

  it("starts for a trusted request, as it was not tried there", async () => {
    const at = await setUp(true)
    const run = await fix(at, { channel: "admin", adminId: admin.id })
    await say(run.id, `${ASKS}\n${gives(at.kit.fullName)}`)
    expect(await issueOf(run.issue.id)).toMatchObject({
      status: "fix_running",
      fixRuns: [{}, { repoId: at.kit.id, trustedName: expect.any(String) }],
    })
  })
})
