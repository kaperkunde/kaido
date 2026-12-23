import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import {
  approveSuggestion,
  commentToFixer,
  setVerdict,
} from "@/lib/core/actions/review"
import { executeAction, type ActionCtx } from "@/lib/core/contracts/action"
import type { Decision } from "@/lib/core/contracts/verdict"
import { COMMENTS_MAX } from "@/lib/core/fix/comments"
import { tick } from "@/lib/core/fix/tick"
import { COMMENTS } from "@/lib/strings/fix"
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

let test: TestDb
let admin: ActionCtx["admin"]

beforeAll(async () => {
  test = await createTestDb()
  admin = await makeAdmin(test.db)
})
afterAll(async () => {
  resetOverrides()
  await test.close()
})
beforeEach(async () => {
  resetOverrides()
  useFakes()
  await test.db.fixRun.deleteMany()
  await test.pg.exec("DELETE FROM queue.jobs")
})

async function setUp(suggested?: Decision["kind"]) {
  const org = await makeOrg(test.db)
  const app = await makeApp(test.db, { orgId: org.id })
  const repo = await makeRepo(test.db, { appId: app.id })
  const issue = await makeIssue(test.db, {
    appId: app.id,
    status: suggested ? "waiting_review" : "open",
  })
  await makeReport(test.db, { issueId: issue.id, text: "Please add dark mode" })
  if (suggested) {
    await test.db.verdict.create({
      data: {
        issueId: issue.id,
        source: "ai",
        kind: "human_review",
        state: "awaiting_review",
        reasoning: "The reviewer thinks this.",
        recommended:
          suggested === "fix"
            ? { kind: "fix", repoId: repo.id }
            : { kind: suggested },
      },
    })
  }
  const ctx: ActionCtx = {
    db: test.db,
    admin,
    orgId: org.id,
    now: new Date(),
  }
  const fix = { kind: "fix" as const, repoId: repo.id }
  return { ctx, issue, repo, fix, number: issue.number }
}

const comments = async (issueId: string) =>
  (
    await test.db.activityEntry.findMany({
      where: { issueId, type: "fixer_comment" },
    })
  ).map((row) => row.body)

async function firstTask(issueId: string) {
  await tick(test.db, new Date(Date.now() + 60_000))
  const run = await test.db.fixRun.findFirstOrThrow({ where: { issueId } })
  return run.taskText!
}

const NOTES = "Also follow the system setting."

describe("notes sent with a fix", () => {
  it("are saved and in the first task, ahead of the suggestion", async () => {
    const at = await setUp()
    const sent = await executeAction(setVerdict, at.ctx, {
      number: at.number,
      decision: at.fix,
      reasoning: "The reviewer thinks this.",
      notes: `  ${NOTES}  `,
    })
    expect(sent).toMatchObject({ ok: true, status: "fix_running" })
    expect(await comments(at.issue.id)).toEqual([NOTES])
    const task = await firstTask(at.issue.id)
    const notes = task.indexOf(NOTES)
    expect(notes).toBeGreaterThan(task.indexOf("Comments from the team"))
    expect(notes).toBeLessThan(task.indexOf("The reviewer thinks this."))
    expect(notes).toBeLessThan(task.indexOf("Please add dark mode"))
    expect(task).toContain("ahead of any report or suggestion that differs")
  })

  it("overrule a hold suggestion", async () => {
    const at = await setUp("hold")
    const sent = await executeAction(setVerdict, at.ctx, {
      number: at.number,
      decision: at.fix,
      notes: NOTES,
    })
    expect(sent).toMatchObject({ ok: true, status: "fix_running" })
    expect(await firstTask(at.issue.id)).toContain(NOTES)
  })

  it("go along when a suggested fix is approved", async () => {
    const at = await setUp("fix")
    const sent = await executeAction(approveSuggestion, at.ctx, {
      number: at.number,
      notes: NOTES,
    })
    expect(sent).toMatchObject({ ok: true, status: "fix_running" })
    expect(await firstTask(at.issue.id)).toContain(NOTES)
  })

  it("are refused with anything but a fix, and nothing is decided", async () => {
    const at = await setUp("hold")
    for (const sent of [
      await executeAction(approveSuggestion, at.ctx, {
        number: at.number,
        notes: NOTES,
      }),
      await executeAction(setVerdict, at.ctx, {
        number: at.number,
        decision: { kind: "hold" },
        notes: NOTES,
      }),
    ]) {
      expect(sent).toMatchObject({
        ok: false,
        message: COMMENTS.notesNeedFix,
      })
    }
    expect(await comments(at.issue.id)).toEqual([])
  })

  it("are kept when the fix cannot be queued, and once", async () => {
    const at = await setUp("fix")
    await test.db.repo.update({
      where: { id: at.repo.id },
      data: { fixingEnabled: false },
    })
    const input = { number: at.number, decision: at.fix, notes: NOTES }
    const refused = await executeAction(setVerdict, at.ctx, input)
    expect(refused).toMatchObject({ ok: false })
    expect(!refused.ok && refused.message).toContain("Fixing is not set up")
    expect(!refused.ok && refused.message).toContain(COMMENTS.saved)
    expect(await comments(at.issue.id)).toEqual([NOTES])

    await test.db.repo.update({
      where: { id: at.repo.id },
      data: { fixingEnabled: true },
    })
    const later = { ...at.ctx, now: new Date(Date.now() + 3_600_000) }
    await executeAction(setVerdict, later, input)
    expect(await comments(at.issue.id)).toEqual([NOTES])
  })

  it("answer a second question with the same word", async () => {
    const { ctx, issue, fix, number } = await setUp()
    const later = (minutes: number) => ({
      ...ctx,
      now: new Date(ctx.now.getTime() + minutes * 60_000),
    })
    const answer = { number, decision: fix, notes: "Yes" }

    expect((await executeAction(setVerdict, ctx, answer)).ok).toBe(true)
    await test.db.fixRun.updateMany({
      where: { issueId: issue.id },
      data: {
        state: "abandoned",
        abandonReason: "needs_person",
        abandonNote: "And the next one?",
        finishedAt: later(10).now,
      },
    })
    expect((await executeAction(setVerdict, later(20), answer)).ok).toBe(true)
    expect(await comments(issue.id)).toEqual(["Yes", "Yes"])
  })

  it("change nothing when left empty", async () => {
    const at = await setUp()
    const sent = await executeAction(setVerdict, at.ctx, {
      number: at.number,
      decision: at.fix,
      notes: "   ",
    })
    expect(sent).toMatchObject({ ok: true, status: "fix_running" })
    expect(await comments(at.issue.id)).toEqual([])
  })

  it("say so when the comments would not fit a task", async () => {
    const at = await setUp()
    await executeAction(commentToFixer, at.ctx, {
      number: at.number,
      text: "a".repeat(3900),
    })
    const sent = await executeAction(setVerdict, at.ctx, {
      number: at.number,
      decision: at.fix,
      notes: "b".repeat(2000),
    })
    expect(sent).toMatchObject({
      ok: false,
      message: COMMENTS.tooMuch(COMMENTS_MAX),
    })
    expect(await test.db.fixRun.count()).toBe(0)
  })
})
