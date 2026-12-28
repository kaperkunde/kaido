import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { getIssue, refileFixerIssue } from "@/lib/core/actions/review"
import { executeAction, type ActionCtx } from "@/lib/core/contracts/action"
import { ingestReport } from "@/lib/core/intake/ingest"
import { publicIssue } from "@/lib/core/portal/status"
import { applyDecision } from "@/lib/core/review/execute"
import type { App, Prisma, Repo } from "@/lib/generated/prisma/client"
import { FINDING, REFILE } from "@/lib/strings/findings"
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

import { FIXER_REPORTER, standingOf } from "./findings"
import { endIssueWaits } from "./issue-wait"

const RAW = "The export of acme-internal has no tool"
const SAFE = "The export has no tool\n\nIt stops at once."

describe("what a fixer filed under the wrong app", () => {
  let test: TestDb
  let admin: ActionCtx["admin"]
  let from: App
  let to: App
  let repo: Repo
  let toRepo: Repo
  const now = new Date()

  beforeAll(async () => {
    test = await createTestDb()
    admin = await makeAdmin(test.db)
  })
  afterAll(() => test.close())
  beforeEach(async () => {
    resetOverrides()
    useFakes()
    await test.db.organization.deleteMany()
    from = await makeApp(test.db)
    to = await makeApp(test.db, { orgId: from.orgId, portalEnabled: true })
    repo = await makeRepo(test.db, { appId: from.id, private: true })
    toRepo = await makeRepo(test.db, { appId: to.id, private: false })
  })

  /** An issue a fixer filed in the first app, and the run that waits for it. */
  async function filed(
    data: Partial<Prisma.IssueUncheckedCreateInput> = {},
    text = `${RAW}\n\nTried: it.`,
  ) {
    const origin = await makeIssue(test.db, {
      appId: from.id,
      status: "fix_running",
    })
    const result = await ingestReport(test.db, {
      appId: from.id,
      channel: "fixer",
      text,
      reporter: { externalId: FIXER_REPORTER },
      confidential: data.confidential,
      now,
    })
    if (!result.ok) throw new Error(result.message)
    const issue = await test.db.issue.update({
      where: { id: result.issue!.id },
      data: { status: "open", ...data },
    })
    const run = await makeFixRun(test.db, {
      issueId: origin.id,
      repoId: repo.id,
      state: "queued",
      waitingForIssueId: issue.id,
      waitingSince: now,
    })
    await test.db.fixerFinding.create({
      data: {
        orgId: from.orgId,
        fixRunId: run.id,
        target: "app",
        title: RAW,
        body: "Tried: it.",
        key: RAW.toLowerCase(),
        issueId: issue.id,
        waitedAt: now,
      },
    })
    return { issue, run }
  }

  const refile = (number: number, input: object = {}) =>
    executeAction(
      refileFixerIssue,
      { db: test.db, admin, orgId: from.orgId, now },
      { number, app: to.slug, text: SAFE, checked: true, ...input },
    )
  const inTo = () =>
    test.db.issue.findMany({
      where: { appId: to.id },
      include: { reports: true, watchers: true, activity: true },
      orderBy: { number: "asc" },
    })
  const read = (id: string) =>
    test.db.issue.findUniqueOrThrow({ where: { id } })
  const waitsFor = async (id: string) =>
    (await test.db.fixRun.findUniqueOrThrow({ where: { id } }))
      .waitingForIssueId

  it("gives the other app the checked words and nothing else", async () => {
    const { issue } = await filed()
    const result = await refile(issue.number, {
      text: `${SAFE}\nSee https://git.example/x or kim@example.org`,
    })
    const [made, ...more] = await inTo()
    expect(more).toEqual([])
    expect(result).toEqual({ ok: true, number: made!.number, closed: true })
    expect(made).toMatchObject({
      status: "new",
      confidential: false,
      reports: [
        {
          channel: "fixer",
          trust: "anonymous",
          text: `${SAFE}\nSee [link] or [email]`,
        },
      ],
      watchers: [{ channel: "none" }],
    })
    expect(JSON.stringify(made)).not.toContain("acme-internal")
    expect(made!.activity.map((entry) => entry.body)).toEqual([
      FINDING.refiled(issue.number, admin.name),
    ])
    expect(await read(issue.id)).toMatchObject({
      appId: from.id,
      status: "closed",
      closeReason: "duplicate",
      duplicateOfId: made!.id,
    })
    // What stays behind is as it was.
    expect(
      await test.db.report.findMany({ where: { issueId: issue.id } }),
    ).toMatchObject([{ appId: from.id, text: `${RAW}\n\nTried: it.` }])
    const shown = await executeAction(
      getIssue,
      { db: test.db, admin, orgId: from.orgId, now },
      { number: issue.number },
    )
    expect(shown).toMatchObject({ issue: { duplicateOf: made!.number } })
  })

  it("does not name the other app's issue on the first one's public page", async () => {
    from = await test.db.app.update({
      where: { id: from.id },
      data: { portalEnabled: true },
      include: { org: true },
    })
    const { issue } = await filed()
    await refile(issue.number)
    const page = await publicIssue(
      test.db,
      from as Parameters<typeof publicIssue>[1],
      issue.number,
      { admin: true },
    )
    expect(page).toMatchObject({ status: "closed", duplicate: null })
  })

  it("files nothing that nobody checked", async () => {
    const { issue } = await filed()
    expect(await refile(issue.number, { checked: false })).toMatchObject({
      ok: false,
      field: "checked",
      message: REFILE.notChecked,
    })
    expect(await inTo()).toEqual([])
    expect((await read(issue.id)).status).toBe("open")
  })

  it("stays confidential, and joins nothing open", async () => {
    const open = await makeIssue(test.db, { appId: to.id, status: "open" })
    await makeReport(test.db, { issueId: open.id, text: SAFE })
    const { issue } = await filed({ confidential: true })
    expect((await refile(issue.number)).ok).toBe(true)
    const [, made] = await inTo()
    expect(made).toMatchObject({ confidential: true, status: "new" })
    expect((await read(issue.id)).duplicateOfId).toBe(made!.id)
  })

  it("keeps the run waiting until the new issue is solved", async () => {
    const { issue, run } = await filed()
    // Named by another run, which follows by way of the duplicate.
    const named = await makeFixRun(test.db, {
      issueId: (await makeIssue(test.db, { appId: from.id })).id,
      repoId: repo.id,
      state: "queued",
      waitingForIssueId: issue.id,
      waitedForIssues: [issue.id],
      waitingSince: now,
    })
    await refile(issue.number)
    const [made] = await inTo()
    expect(await waitsFor(run.id)).toBe(made!.id)
    await endIssueWaits(test.db, repo.id, now)
    expect(await waitsFor(run.id)).toBe(made!.id)
    expect(await waitsFor(named.id)).toBe(issue.id)
    expect(await standingOf(test.db, issue.id)).toMatchObject({
      standing: "waiting",
      issue: { id: made!.id },
    })
    await test.db.issue.update({
      where: { id: made!.id },
      data: { status: "closed", closeReason: "fixed", closedAt: now },
    })
    await endIssueWaits(test.db, repo.id, now)
    expect(await waitsFor(run.id)).toBeNull()
    expect(await waitsFor(named.id)).toBeNull()
  })

  it("leaves a fix for the new issue to a person", async () => {
    const { issue } = await filed()
    await refile(issue.number)
    const [made] = await inTo()
    const applied = await applyDecision(test.db, {
      issueId: made!.id,
      source: "ai",
      decision: { kind: "fix", repoId: toRepo.id, reasoning: "Clear." },
    })
    expect(applied.ok).toBe(true)
    expect((await read(made!.id)).status).toBe("waiting_review")
  })

  it("joins the issue the other app has about the same", async () => {
    const first = await filed()
    const second = await filed(
      { status: "waiting_review" },
      "Nothing here can run it",
    )
    expect(second.issue.id).not.toBe(first.issue.id)
    // Told of twice, in other words the second time.
    await refile(first.issue.number)
    const again = await refile(second.issue.number, { text: "No tool there" })
    const [made, ...more] = await inTo()
    expect(more).toEqual([])
    expect(again).toMatchObject({ ok: true, number: made!.number })
    expect(made!.reports).toHaveLength(2)
    // A second click files nothing.
    expect(await refile(first.issue.number)).toMatchObject({
      ok: false,
      code: "CONFLICT",
    })
    expect((await inTo())[0]!.reports).toHaveLength(2)
  })

  it("stays open for others who reported or follow it", async () => {
    const { issue, run } = await filed()
    const report = await makeReport(test.db, { issueId: issue.id })
    await test.db.watcher.create({
      data: {
        issueId: issue.id,
        reporterId: report.reporterId,
        channel: "email",
      },
    })
    expect(await refile(issue.number)).toMatchObject({
      ok: true,
      closed: false,
    })
    const [made] = await inTo()
    expect(made!.reports).toHaveLength(1)
    expect(made!.watchers).toMatchObject([{ channel: "none" }])
    expect(await read(issue.id)).toMatchObject({
      status: "open",
      duplicateOfId: null,
    })
    expect(
      await test.db.watcher.count({
        where: { issueId: issue.id, channel: "email" },
      }),
    ).toBe(1)
    expect(await test.db.notification.count()).toBe(0)
    expect(await waitsFor(run.id)).toBe(made!.id)
    expect(
      await test.db.activityEntry.count({
        where: {
          issueId: issue.id,
          body: FINDING.sentTo(made!.number, to.name),
        },
      }),
    ).toBe(1)
    expect((await refile(issue.number)).ok).toBe(false)
  })

  it("is only for a fixer's open issue that nobody works on", async () => {
    const { issue } = await filed()
    const plain = await makeIssue(test.db, { appId: from.id, status: "open" })
    const code = async (number: number, input = {}) => {
      const result = await refile(number, input)
      return result.ok ? null : result.code
    }
    expect(await code(plain.number)).toBe("CONFLICT")
    expect(await code(issue.number, { app: from.slug })).toBe("INVALID")
    const elsewhere = await makeApp(test.db)
    expect(await code(issue.number, { app: elsewhere.slug })).toBe("NOT_FOUND")
    await makeFixRun(test.db, {
      issueId: issue.id,
      repoId: repo.id,
      state: "session_running",
    })
    expect(await code(issue.number)).toBe("CONFLICT")
    expect(await inTo()).toEqual([])
  })
})
