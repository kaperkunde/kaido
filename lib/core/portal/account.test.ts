import { resetRateLimits } from "@kaperkunde/security"
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest"

import {
  endSession,
  listMyIssues,
  listUnconfirmed,
  mailSignIn,
  mailUnconfirmed,
  previewSignIn,
  redeemSignIn,
  SESSION_DAYS,
  sessionEmail,
  startSession,
} from "@/lib/core/portal/account"
import { findApp } from "@/lib/core/portal/apps"
import { redeemLink } from "@/lib/core/portal/confirm"
import { requestFollow } from "@/lib/core/portal/status"
import { statusKey, statusPath } from "@/lib/core/portal/status-link"
import { submitReport } from "@/lib/core/portal/submit"
import { createTestDb, type TestDb } from "@/test/db"
import { makeAdmin, makeApp, makeIssue } from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"

let test: TestDb
let mail: ReturnType<typeof useFakes>["mail"]
let n = 0
let email: string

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
  email = `ann${++n}@example.org`
})

const DAY = 24 * 60 * 60 * 1000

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

const words = () => `Export number ${++n} gives an empty file.`
const send = (app: App, signedInAs?: string, text = words()) =>
  submitReport(test.db, {
    app,
    text,
    email,
    signedInAs,
    honeypot: "",
    ip: "203.0.113.1",
  })
const lastToken = () =>
  new URL(mail.at(-1)!.cta!.url).searchParams.get("token")!

/** Files a report and confirms it, as a first visit does. */
async function confirmed(app: App, text?: string) {
  await send(app, undefined, text)
  const token = lastToken()
  const done = await redeemLink(test.db, app, token)
  if (!done.ok) throw new Error("not confirmed")
  return { ...done, token }
}

it("signs in who confirms a report, the first time only", async () => {
  const app = await portalApp()
  const { signIn, token } = await confirmed(app)
  expect(signIn).toBe(email)
  expect(await redeemLink(test.db, app, token)).toMatchObject({
    ok: true,
    signIn: null,
  })
})

it("does not sign in who follows an issue", async () => {
  const app = await portalApp()
  const issue = await makeIssue(test.db, { appId: app.id })
  await requestFollow(test.db, {
    app,
    number: issue.number,
    key: statusKey(issue.id),
    email,
    ip: "203.0.113.2",
  })
  expect(await redeemLink(test.db, app, lastToken())).toMatchObject({
    ok: true,
    signIn: null,
  })
})

it("keeps a session for a year, or until signed out", async () => {
  const now = new Date()
  const { token } = (await startSession(test.db, { email }, now))!
  const at = (days: number) => new Date(now.getTime() + days * DAY)
  expect(await sessionEmail(test.db, token, at(SESSION_DAYS - 1))).toBe(email)
  expect(await sessionEmail(test.db, token, at(SESSION_DAYS + 1))).toBeNull()
  expect(await sessionEmail(test.db, "forged")).toBeNull()
  const row = await test.db.reporterSession.findFirstOrThrow({
    where: { email },
  })
  expect(JSON.stringify(row)).not.toContain(token)

  await endSession(test.db, token)
  expect(await sessionEmail(test.db, token)).toBeNull()
})

it("mails a link that signs in once, also after signing out", async () => {
  await confirmed(await portalApp())
  mail.length = 0
  await mailSignIn(test.db, ` ${email.toUpperCase()} `)
  expect(mail).toMatchObject([{ to: email }])
  const token = lastToken()
  expect(previewSignIn(token)).toEqual({ email })
  const late = new Date(Date.now() + 2 * 60 * 60 * 1000)
  expect((await redeemSignIn(test.db, token, late)).ok).toBe(false)

  const first = await redeemSignIn(test.db, token)
  if (!first.ok) throw new Error("not signed in")
  expect(await sessionEmail(test.db, first.token)).toBe(email)
  await endSession(test.db, first.token)
  expect((await redeemSignIn(test.db, token)).ok).toBe(false)
})

it("takes no other link for a sign-in", async () => {
  await send(await portalApp())
  expect((await redeemSignIn(test.db, lastToken())).ok).toBe(false)
})

it("mails nothing to unknown, blocked and admin addresses", async () => {
  await mailSignIn(test.db, "nobody@example.org")
  expect(mail).toEqual([])
  const app = await portalApp()
  await confirmedAgain(app)
  await test.db.reporter.updateMany({
    where: { externalId: `email:${email}` },
    data: { blockedAt: new Date() },
  })
  await mailSignIn(test.db, email)
  await test.db.reporter.updateMany({
    where: { externalId: `email:${email}` },
    data: { blockedAt: null },
  })
  await makeAdmin(test.db, { email })
  await mailSignIn(test.db, email)
  expect(mail).toEqual([])
})
async function confirmedAgain(app: App) {
  await confirmed(app)
  mail.length = 0
}

it("takes a signed-in reporter's report without a mail", async () => {
  const app = await portalApp({ portalRequireConfirmation: true })
  const sent = await send(app, email)
  expect(sent).toMatchObject({
    kind: "sent",
    issue: { id: expect.any(String) },
  })
  expect(mail).toEqual([])
  const report = await test.db.report.findFirstOrThrow({
    where: { appId: app.id },
    include: { issue: { include: { watchers: true } } },
  })
  expect(report).toMatchObject({ trust: "verified_email", confirmedAt: null })
  expect(report.issue!.watchers).toMatchObject([{ channel: "email" }])
})

it("still mails for another address, and where confirmed ones do not count", async () => {
  expect(await send(await portalApp(), "else@example.org")).toMatchObject({
    kind: "check_email",
  })
  const app = await portalApp({ acceptedTrust: ["unverified_email"] })
  expect(await send(app, email)).toMatchObject({ kind: "check_email" })
})

it("still has a trusted requester confirm each report", async () => {
  const app = await portalApp()
  await test.db.trustedRequester.create({
    data: {
      orgId: app.orgId,
      email,
      proposedById: "a",
      proposedByName: "A",
      confirmedAt: new Date(0),
    },
  })
  expect(await send(app, email)).toMatchObject({ kind: "check_email" })
  expect(
    await test.db.report.findFirst({ where: { appId: app.id } }),
  ).toMatchObject({ pendingEmail: true, issueId: null })
})

it("lists what the address filed and confirmed, in every app", async () => {
  const [one, two] = [await portalApp(), await portalApp()]
  const first = await confirmed(one, "The first thing\nthat is broken here.")
  const second = await confirmed(two)
  await send(one) // Not confirmed: anybody can type an address.
  const own = email
  email = `other${n}@example.org`
  await confirmed(one)

  await test.db.issue.update({
    where: { id: second.issue!.id },
    data: { title: "Reviewed" },
  })
  const list = await listMyIssues(test.db, own)
  expect(list.map((issue) => issue.id).sort()).toEqual(
    [first.issue!.id, second.issue!.id].sort(),
  )
  expect(list.find((issue) => issue.id === first.issue!.id)).toMatchObject({
    app: one.name,
    title: "The first thing that is broken here.",
    path: statusPath(one, first.issue!),
  })
  expect(list.map((issue) => issue.title)).toContain("Reviewed")
})

it("lists nothing the portal may not show", async () => {
  for (const data of [
    { confidential: true },
    { status: "closed", closeReason: "spam" },
  ] as const) {
    const { issue } = await confirmed(await portalApp())
    await test.db.issue.update({ where: { id: issue!.id }, data })
  }
  const app = await portalApp()
  await confirmed(app)
  await test.db.app.update({
    where: { id: app.id },
    data: { portalEnabled: false },
  })
  expect(await listMyIssues(test.db, email)).toEqual([])
})

it("lists a valid issue behind a page of newer spam", async () => {
  const app = await portalApp()
  const { issue } = await confirmed(app)
  const { reporterId } = await test.db.report.findFirstOrThrow({
    where: { issueId: issue!.id },
  })
  for (let i = 0; i < 100; i++) {
    const spam = await makeIssue(test.db, {
      appId: app.id,
      status: "closed",
      closeReason: "spam",
    })
    await test.db.report.create({
      data: {
        appId: app.id,
        issueId: spam.id,
        reporterId,
        channel: "portal",
        trust: "verified_email",
        text: "Spam.",
      },
    })
  }
  const list = await listMyIssues(test.db, email)
  expect(list.map(({ id }) => id)).toEqual([issue!.id])
})

it("signs in one of two who confirm at the same time", async () => {
  for (const portalRequireConfirmation of [false, true]) {
    const app = await portalApp({ portalRequireConfirmation })
    await send(app)
    const token = lastToken()
    const both = await Promise.all([
      redeemLink(test.db, app, token),
      redeemLink(test.db, app, token),
    ])
    expect(both.every((one) => one.ok && one.issue)).toBe(true)
    expect(both.filter((one) => one.ok && one.signIn)).toHaveLength(1)
  }
})

it("limits a signed-in reporter by address, wherever they send from", async () => {
  const app = await portalApp()
  const from = (i: number) =>
    submitReport(test.db, {
      app,
      text: words(),
      email,
      signedInAs: email,
      honeypot: "",
      ip: `198.51.100.${i}`,
    })
  for (let i = 0; i < 5; i++) expect((await from(i)).ok).toBe(true)
  expect(await from(9)).toMatchObject({ code: "RATE_LIMITED" })
})

it("signs in an address no report of which was confirmed, and trusts none", async () => {
  const app = await portalApp({ portalKeyless: true })
  await submitReport(test.db, {
    app,
    text: words(),
    email,
    honeypot: "",
    ip: "203.0.113.1",
    keyless: true,
  })
  const rows = () =>
    test.db.report.findMany({
      where: { appId: app.id },
      include: { reporter: true, issue: { include: { watchers: true } } },
    })
  const before = await rows()
  mail.length = 0
  await mailSignIn(test.db, email)
  expect(mail).toMatchObject([{ to: email }])
  expect((await redeemSignIn(test.db, lastToken())).ok).toBe(true)

  expect(await listMyIssues(test.db, email)).toEqual([])
  expect(await listUnconfirmed(test.db, email)).toMatchObject([
    {
      id: before[0]!.id,
      app: app.name,
      issue: { path: statusPath(app, before[0]!.issue!) },
    },
  ])
  expect(await rows()).toEqual(before)
})

it("confirms an earlier report by a new link, long after the first", async () => {
  for (const portalRequireConfirmation of [false, true]) {
    const app = await portalApp({ portalRequireConfirmation })
    const text = words()
    await send(app, undefined, text)
    const later = new Date(Date.now() + 30 * DAY)
    expect((await redeemLink(test.db, app, lastToken(), later)).ok).toBe(false)

    const [report] = await listUnconfirmed(test.db, email)
    expect(report).toMatchObject({
      text,
      issue: portalRequireConfirmation ? null : { number: expect.any(Number) },
    })
    mail.length = 0
    const input = { email, reportId: report!.id }
    expect((await mailUnconfirmed(test.db, input, later)).ok).toBe(true)
    expect(mail).toMatchObject([{ to: email }])
    // Asking for the link confirms nothing.
    expect(await listUnconfirmed(test.db, email)).toHaveLength(1)

    expect((await redeemLink(test.db, app, lastToken(), later)).ok).toBe(true)
    expect(await listUnconfirmed(test.db, email)).toEqual([])
    expect((await mailUnconfirmed(test.db, input, later)).ok).toBe(false)
  }
  expect(await listMyIssues(test.db, email)).toHaveLength(2)
})

it("keeps back others' unconfirmed reports and what the portal may not show", async () => {
  const app = await portalApp()
  await send(app)
  const [report] = await listUnconfirmed(test.db, email)
  mail.length = 0
  const eve = { email: "eve@example.org", reportId: report!.id }
  expect(await listUnconfirmed(test.db, eve.email)).toEqual([])
  expect((await mailUnconfirmed(test.db, eve)).ok).toBe(false)

  await test.db.issue.updateMany({
    where: { appId: app.id },
    data: { confidential: true },
  })
  expect(await listUnconfirmed(test.db, email)).toEqual([])
  const own = { email, reportId: report!.id }
  expect((await mailUnconfirmed(test.db, own)).ok).toBe(false)
  expect(mail).toEqual([])

  // An app's own word for an address, through the API, is not the portal's.
  await test.db.issue.updateMany({
    where: { appId: app.id },
    data: { confidential: false },
  })
  await test.db.report.update({
    where: { id: report!.id },
    data: { channel: "api" },
  })
  expect(await listUnconfirmed(test.db, email)).toEqual([])
})
