import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import type { Prisma } from "@/lib/generated/prisma/client"
import { EVIDENCE } from "@/lib/strings/evidence"
import { createTestDb, type TestDb } from "@/test/db"
import {
  makeAdmin,
  makeApp,
  makeFixRun,
  makeIssue,
  makeRepo,
  makeReport,
} from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"

import { TASK_CHARS_UNSAID } from "./claude-sessions"
import { citedRuns, evidenceFor } from "./evidence"
import { queueFixRun } from "./queue"
import { buildTask, type TaskInput } from "./task"
import { tick } from "./tick"

/** What a fix is given beside the text of the reports. */

let test: TestDb
let adminId: string

beforeAll(async () => {
  test = await createTestDb()
  adminId = (await makeAdmin(test.db)).id
})
afterAll(() => test.close())
beforeEach(async () => {
  resetOverrides()
  useFakes()
  await test.db.fixRun.deleteMany()
  await test.db.fixerConnection.deleteMany()
})

type Report = Omit<Partial<Prisma.ReportUncheckedCreateInput>, "issueId">

async function setUp(isPrivate = false) {
  const app = await makeApp(test.db)
  const repo = await makeRepo(test.db, { appId: app.id, private: isPrivate })
  return { app, repo }
}
type At = Awaited<ReturnType<typeof setUp>>

/** An earlier run that is over, with something to tell. */
async function earlier(at: At, issue: Partial<Prisma.IssueCreateInput> = {}) {
  const { id: issueId } = await makeIssue(test.db, {
    appId: at.app.id,
    status: "closed",
    ...(issue as object),
  })
  return makeFixRun(test.db, {
    issueId,
    repoId: at.repo.id,
    state: "failed",
    timeline: [
      {
        at: "2026-12-01T10:00:00.000Z",
        event: "Session did not start",
        detail: "The provider said 418 with token=abcdef",
      },
    ],
  })
}

/** The task of a new fix for an issue with these reports. */
async function taskFor(at: At, reports: Report[]) {
  const issue = await makeIssue(test.db, {
    appId: at.app.id,
    status: "fix_running",
  })
  for (const report of reports) {
    await makeReport(test.db, { issueId: issue.id, ...report })
  }
  const queued = await queueFixRun(test.db, {
    issueId: issue.id,
    repoId: at.repo.id,
  })
  if (!queued.ok) throw new Error(queued.message)
  await tick(test.db, new Date())
  const { id } = queued.fixRun
  const run = await test.db.fixRun.findUniqueOrThrow({ where: { id } })
  return run.taskText!
}

const byAdmin = (text: string): Report => ({ channel: "admin", adminId, text })

describe("what a report points to", () => {
  it("knows a run by its name, its session's title and its link", () => {
    const id = "c".repeat(25)
    expect(
      citedRuns([
        `Fix run #12 and 'Fix Kaido issue 5 (run 13)', fix run 12 again`,
        `https://kaido.example/fix-runs/${id} /fix-runs/pulls/${id}x`,
        "CI run 99, run 98",
      ]),
    ).toEqual([{ number: 12 }, { number: 13 }, { fix: id }, { pull: `${id}x` }])
  })

  it("quotes the timeline of a run that an admin's report names", async () => {
    const at = await setUp()
    const run = await earlier(at)
    const task = await taskFor(at, [byAdmin(`See fix run #${run.number}.`)])
    expect(task).toContain(EVIDENCE.heading)
    expect(task).toMatch(
      new RegExp(
        `<untrusted-\\w+ source="timeline of fix run #${run.number}">\\n2026-12-01T10:00:00.000Z Session did not start: The provider said 418 with token=\\[redacted\\]\\nState: failed, for Kaido issue \\d+\\n</untrusted`,
      ),
    )
    // Only the team could read it so far.
    expect(task).toContain("was written in private")
  })

  it("gives nothing for a run that anybody else names", async () => {
    const at = await setUp()
    const run = await earlier(at)
    const text = `See fix run #${run.number}.`
    for (const report of [{ text }, { channel: "admin" as const, text }]) {
      const task = await taskFor(at, [report])
      expect(task).toContain(text)
      expect(task).not.toContain("Session did not start")
      expect(task).not.toContain("Not given")
    }
  })

  it("says so where the run may hold something private, or is not there", async () => {
    const hidden = await setUp(true)
    const run = await earlier(hidden)
    const repo = await makeRepo(test.db, {
      appId: hidden.app.id,
      private: false,
    })
    const report = byAdmin(`See fix run #${run.number} and fix run #4711.`)
    const task = await taskFor({ ...hidden, repo }, [report])
    expect(task).toContain(
      EVIDENCE.withheld([`fix run #${run.number}`, "fix run #4711"]),
    )
    expect(task).not.toContain("Session did not start")
    // In a private one it stays among the team.
    expect(await taskFor(hidden, [report])).toContain("The provider said 418")
  })

  it("keeps a confidential issue's run out of another issue's task", async () => {
    const at = await setUp()
    const run = await earlier(at, { confidential: true })
    const task = await taskFor(at, [byAdmin(`See fix run #${run.number}.`)])
    expect(task).toContain(EVIDENCE.withheld([`fix run #${run.number}`]))
    expect(task).not.toContain("Session did not start")
  })

  it("gives a trusted request no words of anybody else", async () => {
    const at = await setUp()
    const run = await earlier(at)
    const own = await makeIssue(test.db, { appId: at.app.id })
    const fix = await makeFixRun(test.db, {
      issueId: own.id,
      repoId: at.repo.id,
    })
    const give = async () =>
      evidenceFor(test.db, fix, {
        repo: at.repo,
        reports: [{ channel: "api", metadata: { version: "1.2" } }],
        teamWords: [`See fix run #${run.number}.`],
        trusted: true,
      })
    await makeReport(test.db, { issueId: run.issueId, trust: "anonymous" })
    const { shown } = await give()
    expect(shown).toHaveLength(1)
    expect(shown[0]!.text).toMatch(/Z Session did not start\nState: failed/)

    await test.db.report.deleteMany({ where: { issueId: run.issueId } })
    await makeReport(test.db, { issueId: run.issueId, ...byAdmin("Fix it") })
    expect((await give()).shown[0]!.text).toContain("The provider said 418")
  })

  it("gives the run that a fixer filed the issue in", async () => {
    const at = await setUp()
    const run = await earlier(at)
    const issue = await makeIssue(test.db, {
      appId: at.app.id,
      status: "fix_running",
    })
    await makeReport(test.db, { issueId: issue.id, channel: "fixer" })
    await test.db.fixerFinding.create({
      data: {
        orgId: at.app.orgId,
        fixRunId: run.id,
        issueId: issue.id,
        target: "app",
        title: "It stops",
        body: "Stopped by: a limit",
        key: "it stops",
      },
    })
    const queued = await queueFixRun(test.db, {
      issueId: issue.id,
      repoId: at.repo.id,
    })
    if (!queued.ok) throw new Error(queued.message)
    await tick(test.db, new Date())
    const { taskText } = await test.db.fixRun.findUniqueOrThrow({
      where: { id: queued.fixRun.id },
    })
    expect(taskText).toContain("Session did not start: The provider said 418")
  })

  it("quotes what an app sent with a report, under that report's number", async () => {
    const at = await setUp()
    const day = (date: number) => new Date(Date.UTC(2026, 10, date))
    const task = await taskFor(at, [
      { text: "First", createdAt: day(1) },
      { text: "Older", createdAt: day(2), metadata: { version: "1.2" } },
      {
        text: "Newest",
        createdAt: day(3),
        metadata: { version: "1.3", log: "sync: EPIPE" },
      },
    ])
    expect(task).toMatch(/source="report 2">\nNewest\n/)
    expect(task).toMatch(
      /source="what the app sent with report 2">\nlog: sync: EPIPE\nversion: 1\.3\n/,
    )
    expect(task).toMatch(
      /source="what the app sent with report 3">\nversion: 1\.2\n/,
    )
  })
})

describe("the room for it", () => {
  const input: TaskInput = {
    repo: "acme/app",
    appName: "Study",
    issueNumber: 7,
    title: null,
    summary: null,
    reasoning: null,
    reports: ["It fails"],
    baseBranch: "main",
    protectedPaths: [],
    maxLength: TASK_CHARS_UNSAID,
    evidence: {
      shown: [
        { label: "timeline of fix run #1", text: `${"x\n".repeat(3000)}end` },
      ],
      withheld: ["fix run #2"],
      internal: true,
    },
  }

  it("keeps the end of a long timeline", () => {
    const task = buildTask(input)
    expect(task).toContain("[The start was cut for length.]\nx\n")
    expect(task).toContain("x\nend\n</untrusted-")
    expect(task).toContain(EVIDENCE.rule)
  })

  it("never costs a report or a rule anything, and says what is left out", () => {
    let leftOut = 0
    for (let length = 3000; length < 9000; length += 50) {
      const full = { ...input, trusted: true, reports: ["r".repeat(length)] }
      const task = buildTask(full)
      const without = buildTask({ ...full, evidence: null })
      expect(task.length).toBeLessThanOrEqual(TASK_CHARS_UNSAID)
      expect(task.includes("r".repeat(length))).toBe(
        without.includes("r".repeat(length)),
      )
      expect(task.split("\nRules:\n")[1]).toBe(without.split("\nRules:\n")[1])
      if (task.includes(EVIDENCE.noRoom(["timeline of fix run #1"]))) leftOut++
    }
    expect(leftOut).toBeGreaterThan(0)
  })
})
