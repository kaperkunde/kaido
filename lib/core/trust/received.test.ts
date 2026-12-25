import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { addIssueWatcher } from "@/lib/core/actions/review"
import { createNewRequest, fileReport } from "@/lib/core/actions/trust"
import { executeAction, type ActionCtx } from "@/lib/core/contracts/action"
import { ingestReport } from "@/lib/core/intake/ingest"
import { issueDetail } from "@/lib/core/issues/detail"
import { notifyWatchers } from "@/lib/core/notify"
import { sendDue } from "@/lib/core/notify/send"
import type { App } from "@/lib/generated/prisma/client"
import { createTestDb, type TestDb } from "@/test/db"
import { makeAdmin, makeApp, makeIssue } from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"

import { trustedReports } from "./evaluate"

describe("people an admin names by their address", () => {
  let test: TestDb
  let ctx: ActionCtx
  let app: App
  let fakes: ReturnType<typeof useFakes>
  beforeAll(async () => {
    test = await createTestDb()
  })
  beforeEach(async () => {
    fakes = useFakes()
    await test.db.notification.deleteMany()
    // It accepts no address through the portal: an admin still can file.
    app = await makeApp(test.db, { acceptedTrust: ["anonymous"] })
    ctx = {
      db: test.db,
      admin: await makeAdmin(test.db),
      orgId: app.orgId,
      now: new Date(),
    }
  })
  afterAll(async () => {
    resetOverrides()
    await test.close()
  })

  const issueOf = (number: number) =>
    test.db.issue.findUniqueOrThrow({
      where: { orgId_number: { orgId: app.orgId, number } },
      include: { activity: true, reports: true },
    })

  async function mailed(issueId: string) {
    fakes.mail.length = 0
    await notifyWatchers(test.db, { issueId, kind: "fixed", body: "Fixed." })
    await sendDue(test.db, new Date())
    return fakes.mail.map((mail) => mail.to).sort()
  }

  it("files somebody's report for them, without trusting its words", async () => {
    // Even the address of a trusted requester: nobody proved it is theirs.
    await test.db.trustedRequester.create({
      data: {
        orgId: app.orgId,
        email: "ann@example.org",
        label: "owner",
        proposedById: ctx.admin.id,
        proposedByName: ctx.admin.name,
        confirmedAt: new Date(0),
      },
    })
    const filed = await executeAction(fileReport, ctx, {
      app: app.slug,
      email: " Ann@Example.org ",
      text: "The export is empty",
    })
    if (!filed.ok) throw new Error(filed.message)
    expect(filed.merged).toBe(false)
    const issue = await issueOf(filed.number)
    expect(await trustedReports(test.db, issue)).toEqual([])
    expect(issue.activity[0]!.body).toContain(`Filed by ${ctx.admin.name}`)
    const detail = await issueDetail(test.db, issue.id)
    expect(detail.reports[0]).toMatchObject({
      reporter: "an…@example.org",
      trusted: false,
    })
    expect(await mailed(issue.id)).toEqual(["ann@example.org"])
  })

  it("lets a filed report join the issue about the same", async () => {
    const text = "The export is empty"
    const first = await executeAction(fileReport, ctx, {
      app: app.slug,
      email: "ann@example.org",
      text,
    })
    const second = await executeAction(fileReport, ctx, {
      app: app.slug,
      email: "bo@example.org",
      text,
    })
    if (!first.ok || !second.ok) throw new Error("not filed")
    expect(second).toMatchObject({ number: first.number, merged: true })
    const issue = await issueOf(first.number)
    expect(issue.activity).toHaveLength(2)
    expect(await mailed(issue.id)).toContain("bo@example.org")
    // An admin's own request still keeps its own issue.
    const own = await executeAction(createNewRequest, ctx, {
      app: app.slug,
      text,
    })
    expect(own.ok && own.number).not.toBe(first.number)
  })

  it("adds a watcher to an issue, once, and names no address", async () => {
    const issue = await makeIssue(test.db, { appId: app.id })
    const add = (email: string) =>
      executeAction(addIssueWatcher, ctx, { number: issue.number, email })
    expect(await add("Cy@example.org")).toEqual({ ok: true, already: false })
    expect(await add("cy@example.org")).toEqual({ ok: true, already: true })
    expect(await add("cy")).toMatchObject({ ok: false, field: "email" })
    const { activity } = await issueOf(issue.number)
    expect(activity).toHaveLength(1)
    expect(activity[0]!.body).not.toContain("@")
    expect(await mailed(issue.id)).toEqual(["cy@example.org"])

    // A stranger typing the address in the portal does not stop the mail.
    await test.db.app.update({
      where: { id: app.id },
      data: { acceptedTrust: ["unverified_email"] },
    })

    await ingestReport(test.db, {
      appId: app.id,
      channel: "portal",
      text: "Something else",
      reporter: { email: "cy@example.org" },
    })
    expect(await mailed(issue.id)).toEqual(["cy@example.org"])

    await test.db.reporter.updateMany({ data: { blockedAt: new Date() } })
    expect(await add("cy@example.org")).toMatchObject({ code: "CONFLICT" })
  })

  it("does not reach another organization's issue", async () => {
    const other = await makeIssue(test.db, {
      appId: (await makeApp(test.db)).id,
      number: 4711,
    })
    expect(
      await executeAction(addIssueWatcher, ctx, {
        number: other.number,
        email: "cy@example.org",
      }),
    ).toMatchObject({ ok: false, code: "NOT_FOUND" })
  })
})
