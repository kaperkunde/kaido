import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import {
  createOutageKey as createKeyAction,
  getOutageSettings,
  revokeOutageKey as revokeKeyAction,
  setOutageMonitor,
} from "@/lib/core/actions/outages"
import { chooseIssueApp } from "@/lib/core/actions/review"
import { executeAction, type ActionCtx } from "@/lib/core/contracts/action"
import { routeIssue } from "@/lib/core/forge/route"
import { handleReport } from "@/lib/core/intake/api"
import { reopenIssue } from "@/lib/core/issues/manage"
import { fromLines } from "@/lib/core/trust/describe"
import { createTestDb, type TestDb } from "@/test/db"
import {
  makeAdmin,
  makeApiKey,
  makeApp,
  makeFixRun,
  makeOrg,
  makeRepo,
} from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"

import { handleOutage } from "./api"
import { tick } from "./raise"

const START = Date.parse("2026-03-02T10:00:00Z")
const at = (minute: number) => new Date(START + minute * 60_000)
const DAY = 24 * 60

type Monitor = {
  id: number
  name: string
  type?: string
  url?: string
  hostname?: string
  port?: number
}
const web: Monitor = {
  id: 1,
  name: "Shop website",
  type: "http",
  url: "https://user:pw@shop.example/health?token=abc#x",
}
const backup: Monitor = {
  id: 2,
  name: "Nightly backup",
  type: "push",
  url: "https://",
}
const mail: Monitor = {
  id: 3,
  name: "Mail server",
  type: "port",
  url: "https://",
  hostname: "mail.example",
  port: 25,
}

describe("outages", () => {
  let test: TestDb
  let ctx: ActionCtx
  let orgId: string
  let appId: string
  let key: string

  beforeAll(async () => {
    test = await createTestDb()
  })
  afterAll(() => test.close())
  beforeEach(async () => {
    resetOverrides()
    useFakes()
    await test.db.organization.deleteMany()
    orgId = (await makeOrg(test.db)).id
    appId = (await makeApp(test.db, { orgId, slug: "shop", name: "Shop" })).id
    const admin = await makeAdmin(test.db)
    ctx = { db: test.db, admin, orgId, now: at(0) }
    key = await newKey()
  })

  const newKey = async () => {
    const made = await executeAction(createKeyAction, ctx, {})
    if (!made.ok) throw new Error(made.message)
    return made.key
  }
  const post = (body: unknown, minute = 0, bearer = key) =>
    handleOutage(
      test.db,
      new Request("https://kaido.example/api/v1/outages", {
        method: "POST",
        headers: { authorization: `Bearer ${bearer}` },
        body: typeof body === "string" ? body : JSON.stringify(body),
      }),
      at(minute),
    )
  const send = async (
    monitor: Monitor,
    status: number,
    minute: number,
    { important = true, msg = "connect ECONNREFUSED" } = {},
  ) => {
    const answer = await post(
      { heartbeat: { status, msg, important }, monitor, msg: "[x] y" },
      minute,
    )
    expect(answer.status).toBe(200)
  }
  const down = (monitor: Monitor, minute: number, extra = {}) =>
    send(monitor, 0, minute, extra)
  const up = (monitor: Monitor, minute: number) => send(monitor, 1, minute)
  const pass = (minute: number) => tick(test.db, at(minute))
  const issues = () =>
    test.db.issue.findMany({
      orderBy: { number: "asc" },
      include: { reports: true },
    })
  const only = async () => {
    const all = await issues()
    expect(all).toHaveLength(1)
    return all[0]!
  }
  const lines = async (issueId: string) =>
    (
      await test.db.activityEntry.findMany({
        where: { issueId },
        orderBy: { createdAt: "asc" },
      })
    ).map((entry) => entry.body)
  const settings = async () => {
    const got = await executeAction(getOutageSettings, ctx, {})
    if (!got.ok) throw new Error(got.message)
    return got
  }

  it("takes only its own keys, and they open nothing else", async () => {
    const api = await makeApiKey(test.db, appId)
    expect((await post({ msg: "Testing" }, 0, api.key)).status).toBe(401)
    expect((await post({ msg: "Testing" }, 0, "nonsense")).status).toBe(401)
    const report = await handleReport(
      test.db,
      new Request("https://kaido.example/api/v1/reports", {
        method: "POST",
        headers: { authorization: `Bearer ${key}` },
        body: JSON.stringify({ reporter: "a", text: "b" }),
      }),
    )
    expect(report.status).toBe(401)

    const { keys } = await settings()
    await executeAction(revokeKeyAction, ctx, { id: keys[0]!.id })
    expect((await post({ msg: "Testing" })).status).toBe(401)
  })

  it("answers a test message and makes nothing of it", async () => {
    const answer = await post({
      heartbeat: null,
      monitor: null,
      msg: "Testing",
    })
    expect(answer.status).toBe(200)
    await pass(10)
    expect(await issues()).toEqual([])
    expect((await settings()).monitors).toEqual([])
  })

  it("refuses what is not Uptime Kuma's", async () => {
    expect((await post("no json")).status).toBe(400)
    expect((await post({ hello: 1 })).status).toBe(400)
    expect((await post({ heartbeat: { status: 0 } })).status).toBe(400)
    expect((await post("x".repeat(70_000))).status).toBe(413)
  })

  it("waits three minutes, then says what is down", async () => {
    await down(web, 0, { msg: "GET https://a:b@shop.example/x?key=1 failed" })
    await pass(2)
    expect(await issues()).toEqual([])
    await pass(3)
    const issue = await only()
    expect(issue).toMatchObject({
      appId,
      title: "Shop website is down",
      status: "new",
      outage: true,
      kind: "bug",
      appUndecided: false,
    })
    const [report] = issue.reports
    expect(report).toMatchObject({ channel: "monitor" })
    expect(report!.text).toBe(
      [
        "Shop website is down",
        "",
        "Monitor: Shop website",
        "Address: https://shop.example/health",
        "Down since: 2026-03-02 10:00 UTC",
        "Message: GET https://shop.example/x failed",
      ].join("\n"),
    )
    await pass(4)
    await only()
  })

  it("makes none for a restart", async () => {
    await down(web, 0)
    await up(web, 2)
    await pass(3)
    // Nor when the tick comes late.
    await down(web, 10)
    await up(web, 14)
    await pass(15)
    expect(await issues()).toEqual([])
    expect(await test.db.outage.count()).toBe(0)
  })

  it("closes as recovered, and says how long it was down", async () => {
    await down(web, 0)
    await pass(3)
    await up(web, 65)
    const issue = await only()
    expect(issue).toMatchObject({ status: "closed", closeReason: "recovered" })
    expect(issue.reports[0]!.text).toContain(
      "Up again: 2026-03-02 11:05 UTC, after 1 h 5 min",
    )
    expect(await lines(issue.id)).toEqual(
      expect.arrayContaining([
        "Shop website is up again after 1 h 5 min",
        "Closed by itself: recovered",
      ]),
    )
  })

  it("counts reminders on the open issue", async () => {
    await down(web, 0)
    await pass(3)
    await down(web, 30, { important: false, msg: "HTTP 502" })
    const issue = await only()
    expect(issue.reportCount).toBe(2)
    expect(issue.reports[0]!.text).toContain("Message: HTTP 502")
  })

  it("makes one issue of what goes down within two minutes", async () => {
    await down(web, 0)
    await down(backup, 1)
    await down(mail, 2)
    await down({ ...web, id: 9, name: "Later" }, 2.5)
    await pass(3)
    const issue = await only()
    expect(issue.title).toBe(
      "Shop website, Nightly backup and Mail server are down",
    )
    const [report] = issue.reports
    for (const line of [
      "Monitor: Mail server",
      "Address: mail.example:25",
      "none came in time",
    ]) {
      expect(report!.text).toContain(line)
    }
    await pass(6)
    expect((await issues()).map((row) => row.title)).toEqual([
      issue.title,
      "Later is down",
    ])

    // It closes with the last of them.
    await up(web, 10)
    await up(backup, 11)
    expect((await issues())[0]!.status).toBe("new")
    await up(mail, 12)
    expect((await issues())[0]!.status).toBe("closed")
  })

  it("reopens within seven days, and counts", async () => {
    await down(web, 0)
    await pass(3)
    await up(web, 5)
    await down(web, 6 * DAY)
    await pass(6 * DAY + 2)
    expect((await only()).status).toBe("closed")
    await pass(6 * DAY + 3)
    const issue = await only()
    expect(issue).toMatchObject({
      status: "open",
      closeReason: null,
      closedAt: null,
      lastReviewedAt: null,
    })
    expect(issue.reports[0]!.text).toContain("Times down: 2")
    expect(await lines(issue.id)).toContain(
      "Shop website is down again (2 times so far)",
    )
    await up(web, 6 * DAY + 10)
    await down(web, 14 * DAY)
    await pass(14 * DAY + 3)
    expect(await issues()).toHaveLength(2)
  })

  it("keeps one service apart from the server it was down with", async () => {
    await down(web, 0)
    await down(mail, 0)
    await pass(3)
    await up(web, 5)
    await up(mail, 5)
    await down(web, 60)
    await pass(63)
    expect((await issues()).map((row) => row.status)).toEqual(["closed", "new"])
  })

  it("leaves the issue to a fix that is under way", async () => {
    const repo = await makeRepo(test.db, { appId })
    await down(web, 0)
    await pass(3)
    const { id: issueId } = await only()
    const run = await makeFixRun(test.db, {
      issueId,
      repoId: repo.id,
      state: "session_running",
    })
    await test.db.issue.update({
      where: { id: issueId },
      data: { status: "fix_running" },
    })
    await up(web, 10)
    expect((await only()).status).toBe("fix_running")
    expect(await lines(issueId)).toContain(
      "Shop website is up again after 10 min",
    )
    // Down again meanwhile: the same issue, still open.
    await down(web, 20)
    await pass(23)
    expect((await only()).status).toBe("fix_running")

    await test.db.fixRun.update({
      where: { id: run.id },
      data: { state: "failed" },
    })
    await test.db.issue.update({
      where: { id: issueId },
      data: { status: "open" },
    })
    await up(web, 30)
    expect((await only()).status).toBe("closed")
  })

  it("lets an issue be that a person closed or reopened", async () => {
    await down(web, 0)
    await pass(3)
    const { id } = await only()
    await test.db.issue.update({
      where: { id },
      data: { status: "closed", closeReason: "wont_fix", closedAt: at(5) },
    })
    await down(web, 30, { important: false })
    await pass(40)
    expect(await only()).toMatchObject({ closeReason: "wont_fix" })
    await up(web, 50)
    expect(await only()).toMatchObject({ closeReason: "wont_fix" })

    // Another outage is news again.
    await down(web, 60)
    await pass(63)
    const second = (await issues())[1]!
    await up(web, 70)
    const by = { userId: ctx.admin.id, name: ctx.admin.name }
    await reopenIssue(test.db, { issueId: second.id, by, now: at(71) })
    await pass(80)
    expect((await issues())[1]!.status).toBe("open")
  })

  it("reopens one closed as fixed that is still down", async () => {
    await down(web, 0)
    await pass(3)
    const { id } = await only()
    await test.db.issue.update({
      where: { id },
      data: { status: "closed", closeReason: "fixed", closedAt: at(20) },
    })
    await down(web, 30, { important: false })
    await pass(33)
    expect((await only()).status).toBe("open")
  })

  it("ignores a monitor when told to", async () => {
    await down(web, 0)
    const [monitor] = (await settings()).monitors
    expect(monitor).toMatchObject({
      name: "Shop website",
      address: "https://shop.example/health",
      app: "shop",
      downSince: at(0).toISOString(),
    })
    await executeAction(setOutageMonitor, ctx, {
      id: monitor!.id,
      ignored: true,
    })
    await pass(3)
    await down(web, 5)
    await pass(10)
    expect(await issues()).toEqual([])
    const other = { ...ctx, orgId: (await makeOrg(test.db)).id }
    expect(
      await executeAction(setOutageMonitor, other, {
        id: monitor!.id,
        ignored: false,
      }),
    ).toMatchObject({ code: "NOT_FOUND" })
  })

  it("asks which app where the name does not say, and remembers", async () => {
    const other = await makeApp(test.db, { orgId, slug: "blog", name: "Blog" })
    await down(mail, 0)
    await pass(3)
    const issue = await only()
    expect(issue).toMatchObject({ appUndecided: true, appRouting: true })
    // No model is set up here, so a person has to say.
    await routeIssue(test.db, issue.id, at(4))
    expect(await only()).toMatchObject({
      status: "waiting_review",
      appRouting: false,
    })
    expect(
      await executeAction(chooseIssueApp, ctx, {
        number: issue.number,
        app: "blog",
      }),
    ).toMatchObject({ ok: true })
    expect(await only()).toMatchObject({
      appId: other.id,
      appUndecided: false,
      status: "new",
    })
    expect((await settings()).monitors[0]).toMatchObject({ app: "blog" })
    await up(mail, 10)
    // By hand, so the name no longer decides.
    await down({ ...mail, name: "Shop mail" }, 20)
    expect((await settings()).monitors[0]).toMatchObject({ app: "blog" })
  })

  it("makes no issue for an archived app, and never chooses one", async () => {
    const archive = (id: string, archivedAt: Date | null) =>
      test.db.app.update({ where: { id }, data: { archivedAt } })
    // All went down together, so the issue is the shop's.
    const blog = await makeApp(test.db, { orgId, slug: "blog", name: "Blog" })
    const site = { ...mail, name: "Blog site" }
    await down(web, 0)
    await down(backup, 0)
    await down(site, 0)
    await test.db.outageMonitor.updateMany({
      where: { name: backup.name },
      data: { appId, appByHand: true },
    })
    await pass(3)
    const first = await only()
    expect(first.appId).toBe(appId)
    for (const monitor of [web, backup, site]) await up(monitor, 5)

    await archive(appId, at(6))
    await down(web, 10)
    await down(site, 10)
    await pass(13)
    // The blog's is not put on the shop's issue, which nobody sees.
    expect(await issues()).toMatchObject([
      { id: first.id, status: "closed" },
      { appId: blog.id, reportCount: 1 },
    ])
    // A new one goes to the only app that is left.
    await down({ ...web, id: 9, name: "Search" }, 20)
    await pass(23)
    expect((await issues())[2]).toMatchObject({
      appId: blog.id,
      appUndecided: false,
    })

    await archive(appId, null)
    await pass(24)
    expect((await issues())[3]).toMatchObject({ appId })
  })

  it("keeps a monitor when its key is replaced, not when there are two", async () => {
    await down(web, 0)
    await pass(3)
    const first = (await settings()).keys[0]!
    const old = key
    key = await newKey()
    // A second Uptime Kuma has numbers of its own.
    await up(web, 5)
    expect((await only()).status).toBe("new")
    await test.db.outageMonitor.deleteMany({
      where: { key: { id: { not: first.id } } },
    })
    await executeAction(revokeKeyAction, ctx, { id: first.id })
    expect((await post({ msg: "Testing" }, 6, old)).status).toBe(401)
    await up(web, 7)
    expect((await only()).status).toBe("closed")
    expect((await settings()).monitors).toHaveLength(1)
  })

  it("tells the reviewer who it is from", () => {
    const report = {
      id: "r",
      channel: "monitor",
      adminId: null,
      authorId: null,
      authorLogin: null,
      authorAssociation: null,
      postedVia: null,
      reporter: { externalId: "kaido:outages" },
    }
    expect(fromLines(report, undefined).join(" ")).toMatch(
      /Uptime Kuma.*not trusted/,
    )
  })
})
