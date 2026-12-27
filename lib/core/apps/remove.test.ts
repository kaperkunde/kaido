import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { z } from "zod"

import * as appActions from "@/lib/core/actions/apps"
import { listRepositories } from "@/lib/core/actions/forge"
import { listIssues } from "@/lib/core/actions/review"
import {
  executeAction,
  type Action,
  type ActionCtx,
  type AnyAction,
} from "@/lib/core/contracts/action"
import { queueFixRun } from "@/lib/core/fix/queue"
import { ingestReport } from "@/lib/core/intake/ingest"
import { waitingForYou } from "@/lib/core/issues/waiting"
import { findApp, listPortalApps } from "@/lib/core/portal/apps"
import { appsUsing } from "@/lib/core/repos/links"
import { issuesToReview } from "@/lib/core/review/select"
import { kaidoHome, reportKaidoProblem } from "@/lib/core/trust/kaido"
import { ASK } from "@/test/ask"
import { createTestDb, type TestDb } from "@/test/db"
import {
  makeAdmin,
  makeApiKey,
  makeApp,
  makeFixRun,
  makeIssue,
  makeOrg,
  makeRepo,
  makeReporter,
} from "@/test/factories"
import { mcpCall } from "@/test/mcp"

import { verifyApiKey } from "./keys"

describe("removing an app", () => {
  let test: TestDb
  let ctx: ActionCtx
  beforeAll(async () => {
    test = await createTestDb()
    const org = await makeOrg(test.db, { slug: "acme" })
    const admin = await makeAdmin(test.db)
    ctx = { db: test.db, admin, orgId: org.id, now: new Date() }
  })
  afterAll(() => test.close())

  const run = <I extends z.ZodObject, O extends z.ZodObject>(
    action: Action<I, O>,
    input: unknown,
    over: Partial<ActionCtx> = {},
  ) => executeAction(action, { ...ctx, ...over }, input)
  const app = (data = {}) => makeApp(test.db, { orgId: ctx.orgId!, ...data })
  const slugs = async (archived: boolean) => {
    const listed = await run(appActions.listApps, { archived })
    return listed.ok ? listed.apps.map((row) => row.slug) : []
  }

  it("deletes one without issues or reports and leaves the repository", async () => {
    const { id, slug } = await app()
    const repo = await makeRepo(test.db, { appId: id })
    await makeApiKey(test.db, id)
    expect(await run(appActions.getApp, { app: slug })).toMatchObject({
      app: { removal: "delete", archivedAt: null },
    })
    expect(await run(appActions.removeApp, { app: slug })).toMatchObject({
      ok: true,
      outcome: "deleted",
    })
    expect(await test.db.app.findUnique({ where: { id } })).toBeNull()
    expect(await test.db.appRepo.count({ where: { repoId: repo.id } })).toBe(0)
    expect(await test.db.repo.count({ where: { id: repo.id } })).toBe(1)
    expect(await run(appActions.removeApp, { app: slug })).toMatchObject({
      code: "NOT_FOUND",
    })
  })

  it("keeps one whose only report still waits for its address", async () => {
    const { id, slug } = await app()
    const reporter = await makeReporter(test.db, { appId: id })
    await test.db.report.create({
      data: {
        appId: id,
        reporterId: reporter.id,
        channel: "portal",
        trust: "unverified_email",
        text: "Waits for its address",
        pendingEmail: true,
      },
    })
    expect(await run(appActions.removeApp, { app: slug })).toMatchObject({
      outcome: "archived",
    })
  })

  it("archives one with issues, and brings it back as it was", async () => {
    const { id, slug } = await app({ portalEnabled: true })
    const repo = await makeRepo(test.db, { appId: id })
    const { key } = await makeApiKey(test.db, id)
    const issue = await makeIssue(test.db, { appId: id })
    const waits = await makeIssue(test.db, {
      appId: id,
      status: "waiting_review",
    })
    await test.db.verdict.create({
      data: {
        issueId: waits.id,
        source: "ai",
        kind: "human_review",
        state: "awaiting_review",
        ask: ASK,
      },
    })
    const send = () =>
      ingestReport(test.db, {
        appId: id,
        channel: "api",
        text: "It broke again",
        reporter: { externalId: "u1", email: "u1@example.org" },
      })
    const seen = async () => ({
      listed: (await slugs(false)).includes(slug),
      archived: (await slugs(true)).includes(slug),
      portal: (await findApp(test.db, "acme", slug)) !== null,
      home: (await listPortalApps(test.db)).some((row) => row.id === id),
      key: (await verifyApiKey(test.db, key)) !== null,
      repo: (await appsUsing(test.db, repo.id)).length,
      review: (await issuesToReview(test.db, ctx.orgId!)).some(
        (row) => row.id === issue.id,
      ),
      waiting: await test.db.issue.count({ where: waitingForYou(ctx.orgId!) }),
    })
    const live = {
      listed: true,
      archived: false,
      portal: true,
      home: true,
      key: true,
      repo: 1,
      review: true,
      waiting: 1,
    }
    expect(await seen()).toEqual(live)

    expect(await run(appActions.removeApp, { app: slug })).toMatchObject({
      outcome: "archived",
    })
    expect(await seen()).toEqual({
      listed: false,
      archived: true,
      portal: false,
      home: false,
      key: false,
      repo: 0,
      review: false,
      waiting: 0,
    })
    expect(await send()).toMatchObject({ ok: false, code: "NOT_FOUND" })
    expect(
      await queueFixRun(test.db, {
        issueId: issue.id,
        repoId: repo.id,
        decidedBy: "human",
      } as Parameters<typeof queueFixRun>[1]),
    ).toMatchObject({ ok: false })
    expect(await run(appActions.createApiKey, { app: slug })).toMatchObject({
      code: "CONFLICT",
    })
    expect(await run(listRepositories, {})).toMatchObject({
      repositories: expect.arrayContaining([
        expect.objectContaining({ id: repo.id, apps: [] }),
      ]),
    })
    // Off the open list, but readable.
    const numbers = async (filter: object) => {
      const result = await run(listIssues, filter)
      return result.ok ? result.issues.map((row) => row.number) : []
    }
    expect(await numbers({})).not.toContain(issue.number)
    expect(await numbers({ app: slug })).toContain(issue.number)
    expect(await numbers({ status: "all" })).toContain(issue.number)

    expect(await run(appActions.restoreApp, { app: slug })).toMatchObject({
      ok: true,
    })
    expect(await seen()).toEqual(live)
    expect(await send()).toMatchObject({ ok: true })
  })

  it("waits for a fix that is under way", async () => {
    const { id, slug } = await app()
    const repo = await makeRepo(test.db, { appId: id })
    const issue = await makeIssue(test.db, { appId: id })
    const fix = await makeFixRun(test.db, {
      issueId: issue.id,
      repoId: repo.id,
      state: "session_running",
    })
    expect(await run(appActions.removeApp, { app: slug })).toMatchObject({
      code: "CONFLICT",
    })
    await test.db.fixRun.update({
      where: { id: fix.id },
      data: { state: "cancelled" },
    })
    expect(await run(appActions.removeApp, { app: slug })).toMatchObject({
      outcome: "archived",
    })
  })

  it("keeps an undecided issue with the person who chooses its app", async () => {
    const holder = await app()
    const issue = await makeIssue(test.db, {
      appId: holder.id,
      appUndecided: true,
      status: "waiting_review",
    })
    await run(appActions.removeApp, { app: holder.slug })
    const waiting = await test.db.issue.findMany({
      where: waitingForYou(ctx.orgId!),
    })
    expect(waiting.map((row) => row.id)).toContain(issue.id)
  })

  it("asks to bring Kaido's own app back before taking a report", async () => {
    const kaido = await app({ slug: "kaido", name: "Kaido" })
    await makeIssue(test.db, { appId: kaido.id })
    await run(appActions.removeApp, { app: "kaido" })
    expect(await kaidoHome(test.db)).toMatchObject({ app: { archived: true } })
    expect(
      await reportKaidoProblem(test.db, {
        text: "It is slow",
        by: { userId: ctx.admin.id, name: ctx.admin.name },
        throughMcp: false,
        now: ctx.now,
      }),
    ).toMatchObject({ ok: false, code: "CONFLICT" })
  })

  it("works over MCP, and not from another organization", async () => {
    const { slug } = await app()
    const other = await makeOrg(test.db)
    for (const action of [
      appActions.removeApp,
      appActions.restoreApp,
    ] as AnyAction[]) {
      expect(
        await run(action, { app: slug }, { orgId: other.id }),
      ).toMatchObject({ code: "NOT_FOUND" })
    }
    const result = await mcpCall(
      { db: test.db, admin: ctx.admin },
      "remove_app",
      { organization: "acme", app: slug },
    )
    expect(result.structuredContent).toMatchObject({ outcome: "deleted" })
  })
})
