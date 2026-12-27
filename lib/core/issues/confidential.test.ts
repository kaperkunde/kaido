import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest"

import { pushIssueToForge } from "@/lib/core/actions/forge"
import { getIssue } from "@/lib/core/actions/review"
import { createNewRequest, fileReport } from "@/lib/core/actions/trust"
import { executeAction, type ActionCtx } from "@/lib/core/contracts/action"
import { otherWork } from "@/lib/core/fix/inflight"
import { queueFixRun } from "@/lib/core/fix/queue"
import { tick as fixTick } from "@/lib/core/fix/tick"
import { tick as forgeTick } from "@/lib/core/forge/tick"
import { ingestReport } from "@/lib/core/intake/ingest"
import { notifyWatchers } from "@/lib/core/notify"
import { sendDue } from "@/lib/core/notify/send"
import { findApp } from "@/lib/core/portal/apps"
import { publicIssue } from "@/lib/core/portal/status"
import { createTestDb, type TestDb } from "@/test/db"
import { makeAdmin, makeApp, makeIssue, makeRepo } from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"

/** What an admin files as confidential stays with the team. */

const TEXT = "Any visitor can read every invoice"

describe("a confidential issue", () => {
  let test: TestDb
  let ctx: ActionCtx
  let fakes: ReturnType<typeof useFakes>
  let app: Awaited<ReturnType<typeof makeApp>>
  let repo: Awaited<ReturnType<typeof makeRepo>>

  beforeAll(async () => {
    test = await createTestDb()
  })
  afterAll(async () => {
    resetOverrides()
    await test.close()
  })
  beforeEach(async () => {
    fakes = useFakes()
    await test.db.organization.deleteMany()
    await test.db.fixerConnection.deleteMany()
    await test.pg.exec("DELETE FROM queue.jobs")
    app = await makeApp(test.db, {
      pushIssuesToForge: true,
      portalEnabled: true,
      acceptedTrust: ["anonymous", "verified_email"],
    })
    repo = await makeRepo(test.db, {
      appId: app.id,
      parallelFixes: 2,
      private: false,
    })
    ctx = {
      db: test.db,
      admin: await makeAdmin(test.db),
      orgId: app.orgId,
      now: new Date(),
    }
  })

  const issueOf = (number: number) =>
    test.db.issue.findUniqueOrThrow({
      where: { orgId_number: { orgId: app.orgId, number } },
    })

  async function file(confidential?: boolean, email = "ann@example.org") {
    const filed = await executeAction(fileReport, ctx, {
      app: app.slug,
      email,
      text: TEXT,
      confidential,
    })
    if (!filed.ok) throw new Error(filed.message)
    return issueOf(filed.number)
  }

  const report = (extra: object = {}) =>
    ingestReport(test.db, {
      appId: app.id,
      channel: "api",
      text: TEXT,
      reporter: { externalId: "stranger" },
      ...extra,
    })

  const reviewed = (id: string) =>
    test.db.issue.update({
      where: { id },
      data: {
        status: "open",
        lastReviewedAt: new Date(),
        title: "Invoices are open to all",
        publicSummary: "Invoices can be read by anybody.",
      },
    })

  const created = () =>
    fakes.forge.calls.filter((call) => call.method === "createIssue")

  it("is one only where it is asked for", async () => {
    const request = (confidential?: boolean) =>
      executeAction(createNewRequest, ctx, {
        app: app.slug,
        text: TEXT,
        confidential,
      })
    const plain = await request()
    const kept = await request(true)
    if (!plain.ok || !kept.ok) throw new Error("not filed")
    const seen = await executeAction(getIssue, ctx, { number: kept.number })
    expect(seen).toMatchObject({ ok: true, issue: { confidential: true } })
    expect((await issueOf(plain.number)).confidential).toBe(false)
  })

  it("never goes to the forge, by itself or when asked", async () => {
    const kept = await reviewed((await file(true)).id)
    await forgeTick(test.db, new Date())
    expect(created()).toEqual([])
    expect(
      await executeAction(pushIssueToForge, ctx, { issue: kept.number }),
    ).toMatchObject({ ok: false, code: "CONFLICT" })
    expect(created()).toEqual([])

    await reviewed((await makeIssue(test.db, { appId: app.id })).id)
    await forgeTick(test.db, new Date())
    expect(created()).toHaveLength(1)
  })

  it("has no public page, and no link to one", async () => {
    const kept = await reviewed((await file(true)).id)
    const org = await test.db.organization.findUniqueOrThrow({
      where: { id: app.orgId },
    })
    const portal = (await findApp(test.db, org.slug, app.slug))!
    const open = (number: number) =>
      publicIssue(test.db, portal, number, { admin: true })
    expect(await open(kept.number)).toBeNull()

    // One a person closed into it does not name it.
    const other = await makeIssue(test.db, {
      appId: app.id,
      status: "closed",
      closeReason: "duplicate",
      duplicateOfId: kept.id,
      closedAt: new Date(),
    })
    expect(await open(other.number)).toMatchObject({ duplicate: null })

    await notifyWatchers(test.db, {
      issueId: kept.id,
      kind: "fixed",
      body: "Fixed.",
    })
    await sendDue(test.db, new Date())
    expect(fakes.mail).toHaveLength(1)
    expect(fakes.mail[0]!.cta).toBeUndefined()
  })

  it("is joined by nobody, and joins no other", async () => {
    const open = await report()
    const kept = await file(true)
    if (!open.ok) throw new Error(open.message)
    expect(kept.id).not.toBe(open.issue!.id)

    await test.db.issue.delete({ where: { id: open.issue!.id } })
    const later = await report()
    expect(later).toMatchObject({ ok: true, outcome: "new" })

    // Nor by way of one that was closed into it.
    await test.db.issue.updateMany({
      where: { appId: app.id, confidential: false },
      data: {
        status: "closed",
        closedAt: new Date(),
        duplicateOfId: kept.id,
      },
    })
    expect(await report()).toMatchObject({ ok: true, outcome: "new" })
    expect((await issueOf(kept.number)).reportCount).toBe(1)
  })

  it("is not there for an app that guesses its number", async () => {
    const kept = await file(true)
    expect(await report({ issueNumber: kept.number })).toMatchObject({
      ok: false,
      code: "NOT_FOUND",
    })
    expect(await test.db.watcher.count({ where: { issueId: kept.id } })).toBe(1)
  })

  it("is fixed without a word about it on the forge or to others", async () => {
    let now = new Date()
    const pass = async () => {
      now = new Date(now.getTime() + 60_000)
      await fixTick(test.db, now)
    }
    const kept = await reviewed((await file(true)).id)
    const queued = await queueFixRun(test.db, {
      issueId: kept.id,
      repoId: repo.id,
    })
    if (!queued.ok) throw new Error(queued.message)
    const { id } = queued.fixRun
    const read = () => test.db.fixRun.findUniqueOrThrow({ where: { id } })
    await pass()
    const task = (await read()).taskText!
    expect(task).toContain("The team keeps this issue confidential")
    expect(task).not.toContain("Put the same in the commit message")

    // Another session learns that it is at work, and no more.
    const other = await makeIssue(test.db, { appId: app.id })
    const beside = await queueFixRun(test.db, {
      issueId: other.id,
      repoId: repo.id,
    })
    if (!beside.ok) throw new Error(beside.message)
    const work = (await otherWork(test.db, beside.fixRun))!
    expect(work.text).toContain(`Kaido issue ${kept.number}`)
    expect(work.text).not.toMatch(/invoices/i)

    const branch = "claude/task-one"
    fakes.forge.branches.add(`${repo.fullName}:${branch}`)
    fakes.forge.diffs.set(`${repo.fullName}:${branch}`, {
      files: ["src/a.ts"],
      additions: 1,
      deletions: 1,
    })
    fakes.fixer.set((await read()).sessionId!, {
      state: "turn_ended",
      branch,
      lastMessage: {
        text: [
          "KAIDO-NOTE",
          "Cause: invoices were open to all.",
          "",
          "KAIDO-ISSUE: app",
          "Title: Invoices have no tests",
          "Tried: running them.",
        ].join("\n"),
      },
    })
    await vi.waitFor(async () => {
      await pass()
      expect(fakes.forge.pullRequests).toHaveLength(1)
    })
    expect(JSON.stringify(fakes.forge.pullRequests)).not.toMatch(/invoices/i)
    // The team still reads it, on the run.
    expect((await read()).mergeNote).toContain("invoices were open")

    // What the session told of beside it is kept the same way.
    const finding = await test.db.fixerFinding.findFirstOrThrow({
      where: { fixRunId: id },
      include: { issue: true },
    })
    expect(finding.issue?.confidential).toBe(true)
  })
})
