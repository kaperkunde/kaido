import { resetRateLimits } from "@kaperkunde/security"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { handleReport } from "@/lib/core/intake/api"
import { keylessResponseSchema } from "@/lib/core/intake/schema"
import { findApp } from "@/lib/core/portal/apps"
import { redeemLink } from "@/lib/core/portal/confirm"
import { createTestDb, type TestDb } from "@/test/db"
import { makeApiKey, makeApp } from "@/test/factories"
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

const useLink = (app: App) =>
  redeemLink(
    test.db,
    app,
    new URL(mail.at(-1)!.cta!.url).searchParams.get("token")!,
  )

describe("a report without a key", () => {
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
    expect(await useLink(app)).toMatchObject({ ok: true, issue: { number: 1 } })
  })

  it("is with the team at once where any address will do", async () => {
    const app = await portalApp()
    expect(await answer(await post(app, { text: TEXT, email: EMAIL }))).toEqual(
      { outcome: "confirm_email", issue: 1, mailed: true },
    )
    expect(await reports(app)).toMatchObject([{ trust: "unverified_email" }])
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

  it("needs the portal on, and does not tell why it is refused", async () => {
    const off = await portalApp({ portalEnabled: false })
    const one = await post(off, { text: TEXT })
    const two = await post({ ...off, slug: "nope" }, { text: TEXT })
    expect([one.status, two.status]).toEqual([404, 404])
    expect(await one.json()).toEqual(await two.json())
    expect(await reports(off)).toEqual([])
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
    await useLink(app)
    expect(await send()).toEqual({ outcome: "received", issue: 1 })
    expect(mail).toHaveLength(2)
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
