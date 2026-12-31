import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { cardOfIssue } from "@/lib/core/cards/read"
import type { ActionCtx } from "@/lib/core/contracts/action"
import { reopenIssue } from "@/lib/core/issues/manage"
import { applyDecision } from "@/lib/core/review/execute"
import { fixRunSettled } from "@/lib/core/review/hooks"
import { QUESTION } from "@/lib/strings/cards"
import { TRY_AGAIN } from "@/lib/strings/state"
import { createTestDb, type TestDb } from "@/test/db"
import {
  makeAdmin,
  makeApp,
  makeFixRun,
  makeIssue,
  makeOrg,
  makeRepo,
  makeReport,
} from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"

import { pullRequestMerged } from "./hooks"
import { queueFixRun } from "./queue"
import { tick } from "./tick"

/** A merged fix that does not solve all of its issue. */

const NOTE = "KAIDO-NOTE\nWhat: Imports recover sooner.\nChecked: a test."
const OPEN = "The import still stalls. The queue has to be bounded."
const PARTLY = `${NOTE}\nStill open: ${OPEN}`

const elsewhere = (mark: string, repo: string, title: string) =>
  `${mark}: ${repo}\nTitle: ${title}\nNeeded: both sides use it.\nChange: one line.`

describe("a merged fix", () => {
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
    now = new Date(Date.now() - 24 * 60 * 60_000)
    await test.db.organization.deleteMany()
    await test.db.fixerConnection.deleteMany()
    await test.pg.exec("DELETE FROM queue.jobs")
  })

  async function pass(minutes = 1) {
    now = new Date(now.getTime() + minutes * 60_000)
    await tick(test.db, now)
  }

  const read = (id: string) =>
    test.db.fixRun.findUniqueOrThrow({ where: { id } })
  const taskOf = async (id: string) =>
    fakes.fixer.sessions.get((await read(id)).sessionId!)!.run.task

  /** An app's repository, and a shared one that two other apps use. */
  async function setUp() {
    const { id: orgId } = await makeOrg(test.db, { askUntrusted: false })
    const app = await makeApp(test.db, { orgId })
    const repo = await makeRepo(test.db, { appId: app.id, private: true })
    const shared = await makeRepo(test.db, {
      orgId,
      appId: (await makeApp(test.db, { orgId })).id,
      private: true,
    })
    const second = await makeApp(test.db, { orgId })
    await test.db.appRepo.create({
      data: { appId: second.id, repoId: shared.id },
    })
    const issue = await makeIssue(test.db, {
      appId: app.id,
      status: "fix_running",
    })
    await makeReport(test.db, { issueId: issue.id })
    const queued = await queueFixRun(test.db, {
      issueId: issue.id,
      repoId: repo.id,
    })
    if (!queued.ok) throw new Error(queued.message)
    await pass()
    return { orgId, repo, shared, issue, id: queued.fixRun.id }
  }
  type At = Awaited<ReturnType<typeof setUp>>

  /** Its session ends with these words, and a person merges the change. */
  async function mergedWith(at: At, text: string, id = at.id) {
    const branch = `claude/${id}`
    const key = `${at.repo.fullName}:${branch}`
    fakes.forge.branches.add(key)
    fakes.forge.diffs.set(key, {
      files: ["src/a.ts"],
      additions: 1,
      deletions: 0,
    })
    fakes.fixer.set((await read(id)).sessionId!, {
      state: "turn_ended",
      branch,
      lastMessage: { text, at: new Date(now.getTime() + 1000).toISOString() },
    })
    await pass()
    await pass()
    const run = await read(id)
    expect(run.state).toBe("pr_open")
    await pullRequestMerged(test.db, {
      repoId: at.repo.id,
      prNumber: run.prNumber!,
    })
    expect((await read(id)).state).toBe("merged")
  }

  const issueOf = (at: At) =>
    test.db.issue.findUniqueOrThrow({
      where: { id: at.issue.id },
      include: {
        fixRuns: { orderBy: { number: "asc" } },
        verdicts: { where: { state: "awaiting_review" } },
        activity: true,
        notifications: true,
      },
    })
  const card = (at: At) =>
    cardOfIssue(test.db, at.orgId, at.issue.number, new Date())

  it("closes its issue", async () => {
    const at = await setUp()
    expect(await taskOf(at.id)).toContain("\nStill open: ")
    await mergedWith(at, NOTE)
    expect(await issueOf(at)).toMatchObject({
      status: "closed",
      closeReason: "fixed",
      verdicts: [],
    })
  })

  it("keeps it open where a part is left, and asks a person about that", async () => {
    const at = await setUp()
    await mergedWith(at, PARTLY)
    const issue = await issueOf(at)
    expect(issue).toMatchObject({
      status: "waiting_review",
      closeReason: null,
      closedAt: null,
      verdicts: [
        {
          reasoning: TRY_AGAIN.open(OPEN),
          recommended: { kind: "fix", repoId: at.repo.id, delivery: "pr" },
        },
      ],
    })
    expect(issue.notifications.map(({ kind }) => kind)).not.toContain("fixed")
    expect(issue.activity.map(({ body }) => body).join("\n")).toContain(
      TRY_AGAIN.inPart,
    )
    const shown = await card(at)
    expect(shown?.question).toBe(TRY_AGAIN.rest)
    expect(shown?.summary).toContain("The import still stalls.")

    // Nothing starts by itself, and nothing is asked twice.
    await fixRunSettled(test.db, at.id)
    for (let n = 0; n < 5; n++) await pass(10)
    const later = await issueOf(at)
    expect(later.fixRuns).toHaveLength(1)
    expect(later.verdicts.map(({ id }) => id)).toEqual([issue.verdicts[0]!.id])
  })

  it("does the rest in a run of its own after a yes, which then closes it", async () => {
    const at = await setUp()
    await mergedWith(at, PARTLY)
    const yes = await applyDecision(test.db, {
      issueId: at.issue.id,
      source: "human",
      by: { userId: admin.id, name: admin.name },
      decision: { kind: "fix", repoId: at.repo.id, reasoning: "" },
    })
    expect(yes.ok).toBe(true)
    now = new Date()
    await pass()
    const [, second, ...more] = (await issueOf(at)).fixRuns
    expect(more).toEqual([])
    const task = await taskOf(second!.id)
    expect(task).toContain("do not make the merged change again")
    expect(task).toContain(OPEN)
    await mergedWith(at, NOTE, second!.id)
    expect(await issueOf(at)).toMatchObject({
      status: "closed",
      closeReason: "fixed",
    })
  })

  it("leaves it to another fix of the issue that is at work", async () => {
    const at = await setUp()
    await makeFixRun(test.db, {
      issueId: at.issue.id,
      repoId: at.shared.id,
      state: "pr_open",
      prNumber: 900,
    })
    await mergedWith(at, PARTLY)
    expect(await issueOf(at)).toMatchObject({
      status: "fix_running",
      verdicts: [],
    })
  })

  it("asks about a change elsewhere that it needs and nobody filed", async () => {
    const at = await setUp()
    const title = "Send the limit along"
    await mergedWith(
      at,
      `${NOTE}\n${elsewhere("KAIDO-CHANGE", at.shared.fullName, title)}`,
    )
    expect(
      await test.db.fixerFinding.findFirstOrThrow({
        where: { fixRunId: at.id },
      }),
    ).toMatchObject({ held: "several_apps", issueId: null })
    // Another fix here would do the same again.
    expect(await issueOf(at)).toMatchObject({
      status: "waiting_review",
      verdicts: [
        {
          reasoning: TRY_AGAIN.needs(at.shared.fullName, title),
          recommended: { kind: "close", reason: "fixed" },
        },
      ],
    })
    const shown = await card(at)
    expect(shown?.question).toBe(QUESTION.close_fixed)
    expect(shown?.summary).toContain(title)
  })

  it("closes it when what is not filed is a matter of its own", async () => {
    const at = await setUp()
    await mergedWith(
      at,
      `${NOTE}\n${elsewhere("KAIDO-ISSUE", at.shared.fullName, "The same there")}`,
    )
    expect(
      await test.db.fixerFinding.count({
        where: { fixRunId: at.id, held: "several_apps", aside: true },
      }),
    ).toBe(1)
    expect((await issueOf(at)).status).toBe("closed")
  })

  it("names what is not filed beside the part that is left", async () => {
    const at = await setUp()
    await mergedWith(
      at,
      [
        PARTLY,
        elsewhere("KAIDO-ISSUE", at.shared.fullName, "The same there"),
        elsewhere("KAIDO-ISSUE", at.shared.fullName, "And a limit"),
      ].join("\n"),
    )
    const [asked] = (await issueOf(at)).verdicts
    expect(asked!.reasoning).toContain(OPEN)
    expect(asked!.reasoning).toContain(TRY_AGAIN.unfiled(2))
    expect((await card(at))?.summary).toContain("2 problems")
  })

  it("asks whether to try again once a person closed and opened it", async () => {
    const at = await setUp()
    await mergedWith(at, PARTLY)
    const by = { userId: admin.id, name: admin.name }
    await applyDecision(test.db, {
      issueId: at.issue.id,
      source: "human",
      by,
      decision: { kind: "close", reason: "fixed", reasoning: "" },
    })
    expect((await issueOf(at)).status).toBe("closed")
    await reopenIssue(test.db, { issueId: at.issue.id, by, now: new Date() })
    expect((await issueOf(at)).verdicts).toMatchObject([
      { reasoning: TRY_AGAIN.reopened },
    ])
  })
})
