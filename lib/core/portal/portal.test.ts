import { resetRateLimits } from "@kaperkunde/security"
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest"

import * as ingest from "@/lib/core/intake/ingest"
import { findApp, formRules } from "@/lib/core/portal/apps"
import { redeemLink, previewLink } from "@/lib/core/portal/confirm"
import { changeAddress, resendLink } from "@/lib/core/portal/pending"
import { portalReplyUrl, submitReply } from "@/lib/core/portal/reply"
import { sign } from "@/lib/core/portal/shared"
import { plusOne, publicIssue, requestFollow } from "@/lib/core/portal/status"
import { statusKey, statusPath } from "@/lib/core/portal/status-link"
import { submitReport, type SubmitInput } from "@/lib/core/portal/submit"
import { createTestDb, type TestDb } from "@/test/db"
import { makeApp, makeIssue, makeReport } from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"

let test: TestDb
let mail: ReturnType<typeof useFakes>["mail"]

beforeAll(async () => {
  test = await createTestDb()
})
afterAll(async () => {
  resetOverrides()
  await test.close()
})
beforeEach(() => {
  resetRateLimits()
  mail = useFakes().mail
  vi.restoreAllMocks()
})

const TEXT = "The streak counter resets at midnight UTC."

async function portalApp(data: Parameters<typeof makeApp>[1] = {}) {
  const row = await makeApp(test.db, {
    portalEnabled: true,
    acceptedTrust: ["verified_email", "unverified_email", "anonymous"],
    ...data,
  })
  const org = await test.db.organization.findUniqueOrThrow({
    where: { id: row.orgId },
  })
  return (await findApp(test.db, org.slug, row.slug))!
}

type App = Awaited<ReturnType<typeof portalApp>>

const submit = (app: App, input: Partial<SubmitInput> = {}) =>
  submitReport(test.db, {
    app,
    text: TEXT,
    email: "",
    honeypot: "",
    ip: "203.0.113.1",
    ...input,
  })

const linkIn = (index = mail.length - 1) =>
  new URL(mail[index]!.cta!.url).searchParams.get("token")!

const reportsOf = (app: App) =>
  test.db.report.findMany({
    where: { appId: app.id },
    include: { reporter: true },
  })

describe("the form", () => {
  it("asks for what the app accepts", () => {
    const app = {
      acceptedTrust: ["verified_email", "unverified_email"],
      portalAskEmail: false,
      portalRequireConfirmation: false,
    }
    expect(formRules(app)).toMatchObject({
      askEmail: true,
      emailRequired: true,
      holdEmail: false,
    })
    expect(
      formRules({ ...app, acceptedTrust: ["anonymous"], portalAskEmail: true }),
    ).toMatchObject({ emailRequired: false, holdEmail: true })
  })

  it("refuses short text, bad and missing addresses", async () => {
    const app = await portalApp({
      acceptedTrust: ["verified_email", "unverified_email"],
    })
    for (const [input, field] of [
      [{ text: "short" }, "text"],
      [{ text: "x".repeat(10_001) }, "text"],
      [{ email: "nope" }, "email"],
      [{}, "email"],
    ] as const) {
      expect(await submit(app, input)).toMatchObject({ ok: false, field })
    }
    expect(await reportsOf(app)).toEqual([])
  })

  it("drops a filled honeypot and a closed portal", async () => {
    const app = await portalApp()
    expect(await submit(app, { honeypot: "http://spam" })).toMatchObject({
      kind: "ignored",
    })
    expect(await submit({ ...app, portalEnabled: false })).toMatchObject({
      ok: false,
      code: "NOT_FOUND",
    })
    expect(await reportsOf(app)).toEqual([])
  })

  it("rate limits one address", async () => {
    const app = await portalApp()
    for (let i = 0; i < 5; i++) expect((await submit(app)).ok).toBe(true)
    expect(await submit(app)).toMatchObject({ code: "RATE_LIMITED" })
  })

  it("stores an anonymous report", async () => {
    const app = await portalApp()
    expect(await submit(app)).toMatchObject({ kind: "sent" })
    const [report] = await reportsOf(app)
    expect(report).toMatchObject({ trust: "anonymous", channel: "portal" })
    expect(report!.ipHash).not.toContain("203.0.113")
    expect(mail).toEqual([])
  })
})

describe("confirmation", () => {
  it("is unverified until the link is used, once", async () => {
    const app = await portalApp()
    const sent = await submit(app, { email: "Ann@Example.org" })
    expect(sent).toMatchObject({ kind: "check_email", mailed: true })
    let [report] = await reportsOf(app)
    expect(report).toMatchObject({ trust: "unverified_email" })
    expect(mail[0]!.to).toBe("ann@example.org")

    const token = linkIn()
    expect(await previewLink(test.db, app, token)).toMatchObject({
      kind: "report",
      done: false,
      text: TEXT,
    })
    expect((await reportsOf(app))[0]!.confirmedAt).toBeNull()

    expect((await redeemLink(test.db, app, token)).ok).toBe(true)
    expect((await redeemLink(test.db, app, token)).ok).toBe(true)
    ;[report] = await reportsOf(app)
    expect(report).toMatchObject({
      trust: "verified_email",
      reporter: { trust: "verified_email", email: "ann@example.org" },
    })
    expect(report!.confirmedAt).not.toBeNull()
    const watchers = await test.db.watcher.findMany({
      where: { issueId: report!.issueId! },
    })
    expect(watchers).toMatchObject([{ channel: "email" }])
  })

  it("refuses an expired, tampered or foreign link", async () => {
    const app = await portalApp()
    await submit(app, { email: "bo@example.org" })
    const token = linkIn()
    const late = new Date(Date.now() + 49 * 60 * 60 * 1000)
    expect((await redeemLink(test.db, app, token, late)).ok).toBe(false)
    expect((await redeemLink(test.db, app, `${token}0`)).ok).toBe(false)
    expect((await redeemLink(test.db, await portalApp(), token)).ok).toBe(false)
    const other = sign("reply", { i: "x", w: "y" }, new Date())
    expect((await redeemLink(test.db, app, other)).ok).toBe(false)
    expect((await reportsOf(app))[0]!.confirmedAt).toBeNull()
  })

  it("holds the report when the app requires it", async () => {
    const app = await portalApp({ portalRequireConfirmation: true })
    const ingested = vi.spyOn(ingest, "ingestReport")
    await submit(app, { email: "cy@example.org" })
    expect(ingested.mock.calls[0]![1]).toMatchObject({
      holdForConfirmation: true,
    })

    // Intake's part: a held report has no issue until confirmReport.
    const [report] = await reportsOf(app)
    await test.db.report.update({
      where: { id: report!.id },
      data: { issueId: null, pendingEmail: true },
    })
    const issue = await makeIssue(test.db, { appId: app.id })
    const released = vi
      .spyOn(ingest, "confirmReport")
      .mockImplementation(async (db) => {
        const row = await db.report.update({
          where: { id: report!.id },
          data: { issueId: issue.id },
        })
        return { ok: true, report: row, issue, outcome: "new" }
      })
    expect(await redeemLink(test.db, app, linkIn())).toMatchObject({
      issue: { id: issue.id, number: issue.number },
    })
    expect(released).toHaveBeenCalledOnce()
    expect(
      await test.db.watcher.findMany({ where: { issueId: issue.id } }),
    ).toMatchObject([{ channel: "email" }])
  })

  it("does not go by an address an app gave the reporter", async () => {
    const app = await portalApp()
    const sent = await submit(app, { email: "eve@example.org" })
    const first = linkIn()
    await ingest.ingestReport(test.db, {
      appId: app.id,
      channel: "api",
      text: "Something else.",
      reporter: {
        externalId: "email:ann@example.org",
        email: "eve@example.org",
        emailTrusted: true,
      },
    })
    const pending = (sent as unknown as { pending: string }).pending
    await changeAddress(test.db, app, pending, "ann@example.org")
    expect((await redeemLink(test.db, app, first)).ok).toBe(false)
  })

  it("resends, and moves to another address", async () => {
    const app = await portalApp()
    const sent = await submit(app, { email: "typo@example.org" })
    const pending = (sent as unknown as { pending: string }).pending
    const first = linkIn()
    expect((await resendLink(test.db, app, pending)).ok).toBe(true)
    expect(mail).toHaveLength(2)

    const moved = await changeAddress(test.db, app, pending, "di@example.org")
    expect(moved.ok).toBe(true)
    expect(mail.at(-1)!.to).toBe("di@example.org")
    expect((await redeemLink(test.db, app, first)).ok).toBe(false)
    expect((await redeemLink(test.db, app, linkIn())).ok).toBe(true)
    const [report] = await reportsOf(app)
    expect(report!.reporter.email).toBe("di@example.org")
    expect(
      await test.db.watcher.findMany({ where: { issueId: report!.issueId! } }),
    ).toMatchObject([{ reporterId: report!.reporterId, channel: "email" }])
    expect((await resendLink(test.db, app, "forged")).ok).toBe(false)
  })
})

const as = (issue: { id: string }) => ({ key: statusKey(issue.id) })

describe("the private link", () => {
  it("is the only way in, unless an admin is signed in", async () => {
    const app = await portalApp()
    const issue = await makeIssue(test.db, { appId: app.id })
    const other = await makeIssue(test.db, { appId: app.id })
    const open = (access: Parameters<typeof publicIssue>[3]) =>
      publicIssue(test.db, app, issue.number, access)
    for (const key of [undefined, "", "x", [statusKey(issue.id)]]) {
      expect(await open({ key })).toBeNull()
    }
    expect(await open(as(other))).toBeNull()
    expect(await open(as(issue))).toMatchObject({ number: issue.number })
    expect(await open({ admin: true })).toMatchObject({ number: issue.number })
  })

  it("is needed to follow and to +1", async () => {
    const app = await portalApp()
    const issue = await makeIssue(test.db, { appId: app.id, reportCount: 1 })
    const input = { app, number: issue.number, key: "", ip: "203.0.113.9" }
    const missing = { ...input, number: 999_999 }
    const email = "fay@example.org"
    expect(await plusOne(test.db, input)).toEqual(
      await plusOne(test.db, missing),
    )
    expect(await requestFollow(test.db, { ...input, email })).toEqual(
      await requestFollow(test.db, { ...missing, email }),
    )
    expect(mail).toEqual([])
    expect(await test.db.watcher.count({ where: { issueId: issue.id } })).toBe(
      0,
    )
  })

  it("comes with sending a report and with confirming one", async () => {
    const app = await portalApp()
    const sent = await submit(app)
    if (!sent.ok || sent.kind !== "sent") throw new Error("not sent")
    const url = new URL(statusPath(app, sent.issue!), "https://kaido.example")
    expect(
      await publicIssue(test.db, app, sent.issue!.number, {
        key: url.searchParams.get("key"),
      }),
    ).not.toBeNull()

    await submit(app, { email: "gus@example.org", text: `${TEXT} Again.` })
    const redeemed = await redeemLink(test.db, app, linkIn())
    expect(redeemed).toMatchObject({
      issue: { id: expect.any(String), number: expect.any(Number) },
    })
  })

  it("leads from a duplicate to the issue it was closed into", async () => {
    const app = await portalApp()
    const target = await makeIssue(test.db, { appId: app.id })
    const issue = await makeIssue(test.db, {
      appId: app.id,
      status: "closed",
      closeReason: "duplicate",
      duplicateOfId: target.id,
    })
    expect(
      await publicIssue(test.db, app, issue.number, as(issue)),
    ).toMatchObject({
      duplicate: { number: target.number, path: statusPath(app, target) },
    })
  })
})

describe("the status page's forms", () => {
  it("adds a follower once, after confirming", async () => {
    const app = await portalApp()
    const issue = await makeIssue(test.db, { appId: app.id })
    const follow = () =>
      requestFollow(test.db, {
        app,
        number: issue.number,
        key: statusKey(issue.id),
        email: "eve@example.org",
        ip: "203.0.113.2",
      })
    expect((await follow()).ok).toBe(true)
    const watchers = () =>
      test.db.watcher.findMany({ where: { issueId: issue.id } })
    expect(await watchers()).toEqual([])
    await redeemLink(test.db, app, linkIn())
    await follow()
    await redeemLink(test.db, app, linkIn())
    expect(await watchers()).toMatchObject([{ channel: "email" }])
  })

  it("counts a +1 once per visitor", async () => {
    const app = await portalApp()
    const issue = await makeIssue(test.db, { appId: app.id, reportCount: 1 })
    const plus = (ip: string) =>
      plusOne(test.db, {
        app,
        number: issue.number,
        key: statusKey(issue.id),
        ip,
      })
    expect(await plus("203.0.113.3")).toMatchObject({ counted: true })
    expect(await plus("203.0.113.3")).toMatchObject({ counted: false })
    expect(await plus("203.0.113.4")).toMatchObject({ counted: true })
    expect(
      await test.db.issue.findUnique({ where: { id: issue.id } }),
    ).toMatchObject({ reportCount: 3 })
    expect(await test.db.watcher.count({ where: { issueId: issue.id } })).toBe(
      2,
    )
  })

  it("hides spam, other apps and closed portals", async () => {
    const app = await portalApp()
    const spam = await makeIssue(test.db, {
      appId: app.id,
      status: "closed",
      closeReason: "spam",
    })
    const issue = await makeIssue(test.db, { appId: app.id })
    expect(await publicIssue(test.db, app, spam.number, as(spam))).toBeNull()
    expect(await publicIssue(test.db, app, 1e12, as(issue))).toBeNull()
    expect(
      await publicIssue(test.db, await portalApp(), issue.number, as(issue)),
    ).toBeNull()
    const off = { ...app, portalEnabled: false }
    expect(await publicIssue(test.db, off, issue.number, as(issue))).toBeNull()
  })

  it("carries no report text", async () => {
    const app = await portalApp()
    const issue = await makeIssue(test.db, { appId: app.id })
    await makeReport(test.db, { issueId: issue.id, text: "my secret words" })
    const view = await publicIssue(test.db, app, issue.number, as(issue))
    expect(JSON.stringify(view)).not.toContain("secret words")
  })
})

describe("the reply link", () => {
  it("files a reply on its issue as the reporter", async () => {
    const app = await portalApp({ portalEnabled: false })
    const issue = await makeIssue(test.db, { appId: app.id })
    const report = await makeReport(test.db, { issueId: issue.id })
    const url = await portalReplyUrl(test.db, {
      issueId: issue.id,
      reporterId: report.reporterId,
    })
    const token = new URL(url!).searchParams.get("reply")!
    const ingested = vi.spyOn(ingest, "ingestReport")
    const sent = await submitReply(test.db, {
      app,
      token,
      text: "It happens on Firefox too.",
      ip: "203.0.113.5",
    })
    expect(sent).toMatchObject({ issue: { id: issue.id } })
    expect(ingested.mock.calls[0]![1]).toMatchObject({
      issueNumber: issue.number,
      channel: "portal",
    })
    expect(
      await submitReply(test.db, { app, token: "no", text: TEXT, ip: "x" }),
    ).toMatchObject({ code: "NOT_FOUND" })
  })
})
