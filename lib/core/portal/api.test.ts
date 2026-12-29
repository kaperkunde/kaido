import { resetRateLimits } from "@kaperkunde/security"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { handleReport } from "@/lib/core/intake/api"
import { keylessResponseSchema } from "@/lib/core/intake/schema"
import { findApp } from "@/lib/core/portal/apps"
import { redeemLink } from "@/lib/core/portal/confirm"
import {
  APP_LIMIT,
  INSTALL_LIMIT,
  submitReport,
} from "@/lib/core/portal/submit"
import { applyDecision } from "@/lib/core/review/execute"
import { createTestDb, type TestDb } from "@/test/db"
import { makeApiKey, makeApp, makeRepo, makeReporter } from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"

import { handleKeylessReport } from "./api"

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
})

const TEXT = "Sync fails after the update. Version 2.3.1"
const EMAIL = "sam@example.org"

async function portalApp(data: Parameters<typeof makeApp>[1] = {}) {
  const row = await makeApp(test.db, {
    portalEnabled: true,
    portalKeyless: true,
    acceptedTrust: ["verified_email", "unverified_email", "anonymous"],
    portalAskEmail: true,
    ...data,
  })
  const org = await test.db.organization.findUniqueOrThrow({
    where: { id: row.orgId },
  })
  return (await findApp(test.db, org.slug, row.slug))!
}
type App = Awaited<ReturnType<typeof portalApp>>

const post = (
  app: { slug: string; org: { slug: string } },
  body: unknown,
  headers: Record<string, string> = {},
) =>
  handleKeylessReport(
    test.db,
    new Request("http://localhost:3000/", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": "203.0.113.7",
        ...headers,
      },
      body: JSON.stringify(body),
    }),
    { org: app.org.slug, app: app.slug },
  )

const answer = async (response: Response) => {
  expect(response.status).toBe(201)
  return keylessResponseSchema.strict().parse(await response.json())
}

const reports = (app: App) =>
  test.db.report.findMany({ where: { appId: app.id } })

const openLink = (app: App) =>
  redeemLink(
    test.db,
    app,
    new URL(mail.at(-1)!.cta!.url).searchParams.get("token")!,
  )

const byForm = (app: App, ip = "203.0.113.7") =>
  submitReport(test.db, { app, text: TEXT, email: "", honeypot: "", ip })

const from = (ip: string) => ({ "x-forwarded-for": ip })

describe("the limits on reports of people nobody knows", () => {
  const sent = async (
    count: number,
    send: (i: number) => Promise<{ status: number }>,
  ) => {
    let stored = 0
    for (let i = 1; i <= count; i++) {
      if ((await send(i)).status === 201) stored++
    }
    return stored
  }

  it("count an IPv6 network as one, on the form too", async () => {
    const app = await portalApp()
    const at = (i: number) => `2001:db8:1:2::${i.toString(16)}`
    expect(await sent(8, (i) => post(app, { text: TEXT }, from(at(i))))).toBe(5)
    expect(await byForm(app, at(99))).toMatchObject({ code: "RATE_LIMITED" })
    expect(await byForm(app, "2001:db8:1:3::1")).toMatchObject({ ok: true })
  })

  it("hold per app and for the install, however many networks", async () => {
    const at = (app: number, i: number) => from(`198.51.${app}.${i}`)
    const apps = []
    for (let i = 0; i < 5; i++) apps.push(await portalApp())
    const stored = []
    for (const [n, app] of apps.entries()) {
      stored.push(
        await sent(APP_LIMIT + 2, (i) => post(app, { text: TEXT }, at(n, i))),
      )
    }
    expect(stored).toEqual([
      APP_LIMIT,
      APP_LIMIT,
      APP_LIMIT,
      INSTALL_LIMIT - 3 * APP_LIMIT,
      0,
    ])
    // Somebody with a proven address still gets through.
    expect(
      await submitReport(test.db, {
        app: apps[0]!,
        text: TEXT,
        email: EMAIL,
        signedInAs: EMAIL,
        honeypot: "",
        ip: "203.0.113.7",
      }),
    ).toMatchObject({ ok: true, kind: "sent" })
  })

  it("leave the portal's form its own share", async () => {
    const at = (i: number) => from(`198.51.100.${i}`)
    const app = await portalApp()
    expect(
      await sent(APP_LIMIT + 1, (i) => post(app, { text: TEXT }, at(i))),
    ).toBe(APP_LIMIT)
    for (let n = 0; n < 3; n++) {
      const other = await portalApp()
      await sent(APP_LIMIT, (i) => post(other, { text: TEXT }, at(50 + i)))
    }
    expect((await post(await portalApp(), { text: TEXT }, at(99))).status).toBe(
      429,
    )
    // The form has the same limit, for itself.
    let stored = 0
    for (let i = 1; i <= APP_LIMIT + 1; i++) {
      if ((await byForm(app, `203.0.113.${i}`)).ok) stored++
    }
    expect(stored).toBe(APP_LIMIT)
  })

  it("on mails and per app outlast a flood of other requests", async () => {
    const app = await portalApp()
    const mailMe = (i: number) =>
      post(app, { text: TEXT, email: EMAIL }, from(`198.51.100.${i}`))
    expect(await sent(6, mailMe)).toBe(5)
    expect(
      await sent(APP_LIMIT, (i) =>
        post(app, { text: TEXT }, from(`198.51.101.${i}`)),
      ),
    ).toBe(APP_LIMIT - 6)
    // Refused for their type: they cost nothing but a counter each.
    for (let i = 0; i < 10_001; i++) {
      await post(
        app,
        {},
        { ...from(`10.0.${i >> 8}.${i & 255}`), "content-type": "text/plain" },
      )
    }
    expect((await post(app, { text: TEXT }, from("198.51.102.1"))).status).toBe(
      429,
    )
    const other = await portalApp()
    const again = await post(
      other,
      { text: TEXT, email: EMAIL },
      from("198.51.102.2"),
    )
    expect(again.status).toBe(429)
    expect(mail).toHaveLength(5)
  })
})

describe("a fix the AI issue reviewer wants, where nobody is asked about strangers", () => {
  const decide = async (app: App) => {
    await test.db.organization.update({
      where: { id: app.orgId },
      data: { askUntrusted: false },
    })
    const repo = await makeRepo(test.db, { appId: app.id })
    const issue = await test.db.issue.findFirstOrThrow({
      where: { appId: app.id },
    })
    const result = await applyDecision(test.db, {
      issueId: issue.id,
      source: "ai",
      decision: { kind: "fix", repoId: repo.id, reasoning: "Because." },
    })
    if (!result.ok) throw new Error(result.message)
    const runs = await test.db.fixRun.count({ where: { issueId: issue.id } })
    return { kind: result.verdict.kind, runs }
  }

  it("waits for a person until the address is confirmed", async () => {
    for (const email of [undefined, EMAIL]) {
      const app = await portalApp()
      await answer(await post(app, { text: TEXT, email }))
      expect(await decide(app)).toEqual({ kind: "human_review", runs: 0 })
    }
    const app = await portalApp()
    await answer(await post(app, { text: TEXT, email: EMAIL }))
    await openLink(app)
    expect(await decide(app)).toEqual({ kind: "fix", runs: 1 })
  })

  it("waits when such a report joined somebody else's", async () => {
    const app = await portalApp()
    await byForm(app)
    await answer(await post(app, { text: TEXT }))
    expect(await test.db.issue.count({ where: { appId: app.id } })).toBe(1)
    expect(await decide(app)).toEqual({ kind: "human_review", runs: 0 })
  })

  it("starts as before for the portal's form", async () => {
    const app = await portalApp()
    await byForm(app)
    expect(await decide(app)).toEqual({ kind: "fix", runs: 1 })
  })
})

describe("a report without a key", () => {
  it("is answered the same whoever the address is", async () => {
    const app = await portalApp()
    const [trusted, blocked, anybody] = ["t", "b", "a"].map(
      (name) => `${name}@example.org`,
    )
    await test.db.trustedRequester.create({
      data: {
        orgId: app.orgId,
        email: trusted,
        proposedById: "u1",
        proposedByName: "Ada",
        confirmedAt: new Date(),
      },
    })
    await makeReporter(test.db, {
      appId: app.id,
      externalId: `email:${blocked}`,
      email: blocked,
      blockedAt: new Date(),
    })
    const key = (email?: string) => ({ "idempotency-key": `k-${email}` })
    for (const [i, email] of [trusted, blocked, anybody].entries()) {
      const at = from(`198.51.100.${i}`)
      const send = (text: string) =>
        post(app, { text, email }, { ...at, ...key(email) })
      expect(await answer(await send(TEXT))).toEqual({
        outcome: "confirm_email",
        issue: null,
        mailed: true,
      })
      expect(mail.at(-1)!.to).toBe(email)
      // Nor by what is stored.
      expect((await send(`${TEXT}!`)).status).toBe(409)
      if (email === blocked) {
        expect(await openLink(app)).toMatchObject({ code: "FORBIDDEN" })
      }
    }
    // Only anybody's is with the team.
    expect(await test.db.issue.count({ where: { appId: app.id } })).toBe(1)
  })

  it("is stored as anybody's", async () => {
    const app = await portalApp()
    expect(await answer(await post(app, { text: TEXT }))).toEqual({
      outcome: "received",
      issue: 1,
    })
    expect(await reports(app)).toMatchObject([
      { channel: "portal", trust: "anonymous", vouchedKeyId: null },
    ])
    expect(mail).toEqual([])
  })

  it("waits for the link where the app wants a confirmed address", async () => {
    const app = await portalApp({ acceptedTrust: ["verified_email"] })
    const sent = await answer(await post(app, { text: TEXT, email: EMAIL }))
    expect(sent).toEqual({
      outcome: "confirm_email",
      issue: null,
      mailed: true,
    })
    expect(await test.db.issue.count({ where: { appId: app.id } })).toBe(0)
    expect(await openLink(app)).toMatchObject({
      ok: true,
      issue: { number: 1 },
    })
  })

  it("is with the team at once where any address will do", async () => {
    const app = await portalApp()
    expect(await answer(await post(app, { text: TEXT, email: EMAIL }))).toEqual(
      { outcome: "confirm_email", issue: null, mailed: true },
    )
    expect(await reports(app)).toMatchObject([{ trust: "unverified_email" }])
    expect(await test.db.issue.count({ where: { appId: app.id } })).toBe(1)
  })

  it("says when an address is missing or anything else is wrong", async () => {
    const app = await portalApp({ acceptedTrust: ["verified_email"] })
    for (const [body, field] of [
      [{ text: TEXT }, "email"],
      [{ text: TEXT, email: "nope" }, "email"],
      [{ text: "short", email: EMAIL }, "text"],
      [{ text: TEXT, email: EMAIL, reporterTrusted: true }, undefined],
      [{ text: TEXT, email: EMAIL, emailTrusted: true }, undefined],
    ] as const) {
      const response = await post(app, body)
      expect(response.status).toBe(400)
      expect((await response.json()).field).toBe(field)
    }
    const form = await post(
      app,
      { text: TEXT, email: EMAIL },
      { "content-type": "text/plain" },
    )
    expect(form.status).toBe(415)
    expect(await reports(app)).toEqual([])
  })

  it("needs the portal and its own switch, and does not tell which", async () => {
    const closed = await portalApp({ portalEnabled: false })
    const formOnly = await portalApp({ portalKeyless: false })
    const answers = []
    for (const app of [closed, formOnly, { ...closed, slug: "nope" }]) {
      const response = await post(app, { text: TEXT })
      expect(response.status).toBe(404)
      answers.push(await response.json())
    }
    expect(answers[1]).toEqual(answers[0])
    expect(answers[2]).toEqual(answers[0])
    expect([...(await reports(closed)), ...(await reports(formOnly))]).toEqual(
      [],
    )
    // The portal's own form does not need it.
    expect(await byForm(formOnly)).toMatchObject({ ok: true, kind: "sent" })
  })

  it("has the portal's limits", async () => {
    const app = await portalApp()
    for (let i = 0; i < 5; i++) await answer(await post(app, { text: TEXT }))
    const response = await post(app, { text: TEXT })
    expect(response.status).toBe(429)
    expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0)
  })
})

describe("sent again with its Idempotency-Key", () => {
  const again = { "idempotency-key": "k1" }

  it("is stored once, mails again, and is received once confirmed", async () => {
    const app = await portalApp({ acceptedTrust: ["verified_email"] })
    const send = async () =>
      answer(await post(app, { text: TEXT, email: EMAIL }, again))
    const first = await send()
    expect(await send()).toEqual(first)
    expect(mail).toHaveLength(2)
    expect(await reports(app)).toHaveLength(1)
    await openLink(app)
    expect(await send()).toEqual({ outcome: "received", issue: 1 })
    expect(mail).toHaveLength(2)
  })

  it("is known without an address from another network too", async () => {
    const app = await portalApp()
    const first = await answer(await post(app, { text: TEXT }, again))
    const elsewhere = { ...again, ...from("198.51.100.9") }
    expect(await answer(await post(app, { text: TEXT }, elsewhere))).toEqual(
      first,
    )
    expect(await reports(app)).toHaveLength(1)
    const other = await post(app, { text: `${TEXT}!` }, elsewhere)
    expect(other.status).toBe(409)
  })

  it("refuses the key for other words, or one too long", async () => {
    const app = await portalApp()
    await answer(await post(app, { text: TEXT }, again))
    const other = await post(app, { text: `${TEXT}!` }, again)
    expect(other.status).toBe(409)
    const long = await post(
      app,
      { text: TEXT },
      { "idempotency-key": "x".repeat(201) },
    )
    expect(long.status).toBe(400)
  })

  it("cannot take a key from the app's own server", async () => {
    const app = await portalApp()
    const { key } = await makeApiKey(test.db, app.id)
    await answer(await post(app, { text: TEXT }, again))
    const keyed = await handleReport(
      test.db,
      new Request("http://localhost:3000/api/v1/reports", {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, ...again },
        body: JSON.stringify({ reporter: "u1", text: "Something else" }),
      }),
    )
    expect(keyed.status).toBe(201)
  })
})
