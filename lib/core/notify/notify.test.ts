import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest"

import { secretBox } from "@/lib/core/security/secrets"
import { verifyWithTimestamp } from "@/lib/core/security/hmac"
import { statusKey } from "@/lib/core/portal/status-link"
import { createTestDb, type TestDb } from "@/test/db"
import {
  makeAdmin,
  makeApp,
  makeIssue,
  makeReport,
  makeReporter,
  makeRepo,
} from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"

import { notifyWatchers } from "."
import { readReplyToken } from "./reply-link"
import { sendDue, type SendDeps } from "./send"

describe("notifications", () => {
  let test: TestDb
  let fakes: ReturnType<typeof useFakes>
  beforeAll(async () => {
    test = await createTestDb()
  })
  afterAll(() => test.close())
  beforeEach(async () => {
    fakes = useFakes()
    await test.db.notification.deleteMany()
  })
  afterEach(resetOverrides)

  async function setup() {
    const app = await makeApp(test.db, {
      webhookUrl: "https://app.example/hook",
    })
    await test.db.app.update({
      where: { id: app.id },
      data: {
        webhookSecretBox: secretBox(`app-webhook:${app.id}`).seal("whsec_test"),
      },
    })
    const repo = await makeRepo(test.db, { appId: app.id })
    const issue = await makeIssue(test.db, {
      appId: app.id,
      forgeRepoId: repo.id,
      forgeNumber: 4,
    })
    const watch = async (
      channel: "webhook" | "email" | "forge" | "none",
      data: Parameters<typeof makeReporter>[1] = {},
    ) => {
      const reporter = await makeReporter(test.db, { appId: app.id, ...data })
      await test.db.watcher.create({
        data: { issueId: issue.id, reporterId: reporter.id, channel },
      })
      return reporter
    }
    return { app, repo, issue, watch }
  }

  const calls: {
    url: string
    headers: Record<string, string>
    body: string
  }[] = []
  const answering = (status: number): SendDeps => ({
    fetch: async (url, init) => {
      calls.push({ url, ...init })
      return { status }
    },
  })

  it("skips the anonymous and the unconfirmed", async () => {
    const { issue, watch } = await setup()
    await watch("none")
    await watch("webhook", { trust: "anonymous" })
    await watch("email", { email: "no@example.org" })
    await watch("email", {
      email: "yes@example.org",
      emailVerifiedAt: new Date(),
    })
    const result = await notifyWatchers(test.db, {
      issueId: issue.id,
      kind: "question",
      body: "Which browser?",
    })
    expect(result).toEqual({ ok: true, queued: 1 })
    await sendDue(test.db, new Date(), answering(200))
    expect(fakes.mail.map((mail) => mail.to)).toEqual(["yes@example.org"])
    const token = new URL(fakes.mail[0]!.cta!.url).searchParams.get("reply")!
    expect(readReplyToken(token)?.issueId).toBe(issue.id)
  })

  it("tells of a confidential issue's fix only admins until it is merged", async () => {
    calls.length = 0
    const { issue, watch } = await setup()
    const emailVerifiedAt = new Date()
    await makeAdmin(test.db, { email: "kim@example.org" })
    await watch("email", { email: "Kim@example.org", emailVerifiedAt })
    await watch("email", { email: "k_m@example.org", emailVerifiedAt })
    // Its app says it is an admin's address: nobody confirmed that.
    await watch("webhook", { email: "kim@example.org" })
    const tell = (kind: "fix_started" | "fixed") =>
      notifyWatchers(test.db, { issueId: issue.id, kind, body: "News" })
    const send = () => sendDue(test.db, new Date(), answering(200))
    const mails = () =>
      fakes.mail.splice(0).map(({ to, subject, heading, cta }) => ({
        to: to.toLowerCase(),
        numbered: `${subject} ${heading}`.includes(`#${issue.number}`),
        linked: cta !== undefined,
      }))
    const kim = { to: "kim@example.org", numbered: true, linked: false }

    // On its way when the issue is made confidential.
    expect(await tell("fix_started")).toMatchObject({ queued: 3 })
    await test.db.issue.update({
      where: { id: issue.id },
      data: { confidential: true },
    })
    expect(await send()).toEqual({ sent: 1, failed: 2 })
    expect(mails()).toEqual([kim])

    expect(await tell("fix_started")).toMatchObject({ queued: 1 })
    await send()
    expect(mails()).toEqual([kim])
    expect(calls).toEqual([])

    expect(await tell("fixed")).toMatchObject({ queued: 3 })
    await send()
    expect(mails()).toEqual(
      expect.arrayContaining([
        kim,
        { to: "k_m@example.org", numbered: false, linked: false },
      ]),
    )
    expect(calls).toHaveLength(1)
  })

  it("signs the webhook, retries after a failure and gives up", async () => {
    calls.length = 0
    const { app, issue, watch } = await setup()
    await watch("webhook")
    await notifyWatchers(test.db, {
      issueId: issue.id,
      kind: "reply",
      body: "Hello",
    })
    let now = new Date()
    expect(await sendDue(test.db, now, answering(500))).toEqual({
      sent: 0,
      failed: 1,
    })
    const [call] = calls
    expect(
      verifyWithTimestamp(
        "whsec_test",
        call!.body,
        call!.headers["x-kaido-timestamp"],
        call!.headers["x-kaido-signature"],
        { now },
      ),
    ).toBe(true)
    expect(JSON.parse(call!.body)).toMatchObject({
      event: "issue.reply",
      message: "Hello",
    })
    // Not due yet.
    expect(await sendDue(test.db, now, answering(200))).toEqual({
      sent: 0,
      failed: 0,
    })
    now = new Date(now.getTime() + 2 * 60_000)
    expect(await sendDue(test.db, now, answering(200))).toEqual({
      sent: 1,
      failed: 0,
    })
    const delivery = await test.db.webhookDelivery.findUniqueOrThrow({
      where: { appId: app.id },
    })
    expect(delivery).toMatchObject({ ok: true, status: 200 })

    await notifyWatchers(test.db, {
      issueId: issue.id,
      kind: "reply",
      body: "Again",
    })
    for (let i = 0; i < 6; i++) {
      now = new Date(now.getTime() + 24 * 60 * 60_000)
      await sendDue(test.db, now, answering(500))
    }
    const last = await test.db.notification.findFirstOrThrow({
      where: { issueId: issue.id, status: "failed" },
    })
    expect(last.attempts).toBe(6)
  })

  it("gives the private status link by mail and webhook, with the portal on", async () => {
    calls.length = 0
    const { app, issue, watch } = await setup()
    await test.db.app.update({
      where: { id: app.id },
      data: { portalEnabled: true },
    })
    await watch("webhook")
    await watch("email", {
      email: "yes@example.org",
      emailVerifiedAt: new Date(),
    })
    await notifyWatchers(test.db, {
      issueId: issue.id,
      kind: "fixed",
      body: "Fixed.",
    })
    await sendDue(test.db, new Date(), answering(200))
    const url = fakes.mail[0]!.cta!.url
    expect(new URL(url).searchParams.get("key")).toBe(statusKey(issue.id))
    const sent = JSON.parse(calls[0]!.body) as { issue: { url: string } }
    expect(sent.issue.url).toBe(url)
  })

  it("leaves the title of a confidential issue out of the webhook", async () => {
    calls.length = 0
    const { app, issue, watch } = await setup()
    const kept = await makeIssue(test.db, {
      appId: app.id,
      confidential: true,
      title: "Invoices are open to all",
    })
    const reporter = await watch("webhook")
    // Theirs was closed into the confidential one, which they follow now.
    await test.db.watcher.create({
      data: { issueId: kept.id, reporterId: reporter.id, channel: "webhook" },
    })
    for (const { id } of [issue, kept]) {
      await notifyWatchers(test.db, {
        issueId: id,
        kind: "fixed",
        body: "Fixed.",
      })
    }
    await sendDue(test.db, new Date(), answering(200))
    const titles = calls.map(
      ({ body }) =>
        (
          JSON.parse(body) as {
            issue: { number: number; title: string | null }
          }
        ).issue,
    )
    expect(titles).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ number: issue.number, title: issue.title }),
        expect.objectContaining({ number: kept.number, title: null }),
      ]),
    )
    expect(JSON.stringify(calls)).not.toContain("Invoices")
  })

  it("comments once on the forge for several watchers", async () => {
    const { repo, issue, watch } = await setup()
    await watch("forge")
    await watch("forge")
    const own = await watch("forge")
    await makeReport(test.db, {
      issueId: issue.id,
      reporterId: own.id,
      channel: "forge",
      repoId: repo.id,
      forgeRef: "issue:9",
    })
    await notifyWatchers(test.db, {
      issueId: issue.id,
      kind: "fixed",
      body: "Fixed.",
    })
    await sendDue(test.db, new Date())
    expect(
      fakes.forge.comments.map((comment) => comment.number).sort(),
    ).toEqual([4, 9])
    expect(
      await test.db.notification.count({ where: { status: "sent" } }),
    ).toBe(3)
  })
})
