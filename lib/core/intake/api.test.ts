import { resetRateLimits } from "@kaperkunde/security"
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest"

import { makeApiKey, makeApp } from "@/test/factories"
import { createTestDb, type TestDb } from "@/test/db"
import { resetOverrides, useFakes } from "@/test/fakes"

import { trustApiKey } from "@/lib/core/apps/keys"

import { handleReport, LIMITS, MAX_REPORT_BYTES } from "./api"
import { openApiDocument } from "./openapi"
import {
  keylessRequestSchema,
  keylessResponseSchema,
  reportRequestSchema,
  reportResponseSchema,
} from "./schema"

let test: TestDb

beforeAll(async () => {
  test = await createTestDb()
})
afterAll(() => test.close())
beforeEach(() => {
  useFakes()
  resetRateLimits()
})
afterEach(resetOverrides)

async function setup() {
  const app = await makeApp(test.db)
  const { key, id } = await makeApiKey(test.db, app.id)
  return { app, key, keyId: id }
}

const post = (
  key: string | null,
  body: unknown,
  ip = "203.0.113.7",
  sendKey?: string,
) =>
  handleReport(
    test.db,
    new Request("http://localhost:3000/api/v1/reports", {
      method: "POST",
      headers: {
        "x-forwarded-for": ip,
        ...(key ? { authorization: `Bearer ${key}` } : {}),
        ...(sendKey === undefined ? {} : { "idempotency-key": sendKey }),
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  )

const report = (reporter = "u1") => ({
  reporter,
  email: "u1@example.org",
  text: "Streak resets at midnight",
})

describe("POST /api/v1/reports", () => {
  it("stores a report and says where it went", async () => {
    const { key } = await setup()
    const response = await post(key, report())
    expect(response.status).toBe(201)
    const body = await response.json()
    expect(reportResponseSchema.parse(body)).toMatchObject({
      issue: 1,
      outcome: "new",
    })
    const stored = await test.db.report.findUniqueOrThrow({
      where: { id: body.id },
    })
    expect(stored.ipHash).toMatch(/^[0-9a-f]{32}$/)
  })

  it("refuses a missing, wrong or revoked key", async () => {
    const { key, keyId } = await setup()
    expect((await post(null, report())).status).toBe(401)
    expect((await post("kd_live_nope", report())).status).toBe(401)
    await test.db.apiKey.update({
      where: { id: keyId },
      data: { revokedAt: new Date() },
    })
    const response = await post(key, report())
    expect(response.status).toBe(401)
    expect(response.headers.get("content-type")).toBe(
      "application/problem+json",
    )
  })

  it("answers problems for bad bodies", async () => {
    const { key } = await setup()
    expect((await post(key, "not json")).status).toBe(400)
    const typo = await post(key, { ...report(), emailTrused: true })
    expect(typo.status).toBe(400)
    const empty = await post(key, { ...report(), text: "  " })
    expect(await empty.json()).toMatchObject({ field: "text" })
    const huge = await post(key, "x".repeat(MAX_REPORT_BYTES + 1))
    expect(huge.status).toBe(413)
    const unknown = await post(key, { ...report(), issueId: 999 })
    expect(unknown.status).toBe(404)
    const anonymous = await post(key, { reporter: "a", text: "Hi" })
    expect(anonymous.status).toBe(403)
  })

  describe("with an Idempotency-Key", () => {
    const send = (key: string, sendKey: string, body: unknown = report()) =>
      post(key, body, undefined, sendKey)

    it("stores a report sent again once, and answers the same", async () => {
      const { app, key } = await setup()
      const first = await send(key, "a")
      const again = await send(key, "a")
      expect([first.status, again.status]).toEqual([201, 201])
      expect(await again.json()).toEqual(await first.json())
      expect(await test.db.report.count({ where: { appId: app.id } })).toBe(1)
      const issue = await test.db.issue.findFirstOrThrow({
        where: { appId: app.id },
      })
      expect(issue.reportCount).toBe(1)
    })

    it("stores one of two that arrive together", async () => {
      const { app, key } = await setup()
      const both = await Promise.all([send(key, "a"), send(key, "a")])
      const [one, two] = await Promise.all(both.map((r) => r.json()))
      expect(one).toEqual(two)
      expect(await test.db.report.count({ where: { appId: app.id } })).toBe(1)
    })

    it("answers a merged report and a reply as the first time", async () => {
      const { key } = await setup()
      await send(key, "a")
      const reply = { ...report(), text: "Still so", issueId: 1 }
      for (let i = 0; i < 2; i++) {
        expect(await (await send(key, "b")).json()).toMatchObject({
          outcome: "merged",
        })
        expect(await (await send(key, "c", reply)).json()).toMatchObject({
          outcome: "reply",
        })
      }
    })

    it("refuses the key for other words or another reporter", async () => {
      const { key } = await setup()
      await send(key, "a")
      const words = await send(key, "a", { ...report(), text: "Other" })
      expect(words.status).toBe(409)
      expect((await send(key, "a", report("u2"))).status).toBe(409)
    })

    it("keeps the keys of apps apart, and refuses a bad one", async () => {
      const one = await setup()
      const two = await setup()
      await send(one.key, "a")
      const other = await send(two.key, "a", { ...report(), text: "Other" })
      expect(other.status).toBe(201)
      expect((await send(one.key, "")).status).toBe(400)
      expect((await send(one.key, "x".repeat(201))).status).toBe(400)
    })
  })

  const expectLimited = async (response: Response) => {
    expect(response.status).toBe(429)
    expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0)
  }

  it("limits each reporter", async () => {
    const { key } = await setup()
    for (let i = 0; i < LIMITS.reporter.max; i++) {
      expect((await post(key, report())).status).toBe(201)
    }
    await expectLimited(await post(key, report()))
    expect((await post(key, report("u2"))).status).toBe(201)
  })

  it("limits each key", async () => {
    const { key } = await setup()
    // Bad bodies count, and are quick. A new address each keeps that limit away.
    for (let i = 0; i < LIMITS.key.max; i++) {
      await post(key, "x", `198.51.100.${i}`)
    }
    await expectLimited(await post(key, report(), "198.51.100.200"))
  })

  it("limits each address, before looking at the key", async () => {
    for (let i = 0; i < LIMITS.ip.max; i++) await post("wrong", report())
    await expectLimited(await post("wrong", report()))
  })
})

describe("the OpenAPI document", () => {
  const document = openApiDocument()
  const schemas = document.components.schemas as unknown as Record<
    string,
    { properties: Record<string, unknown>; required?: string[] }
  >

  it("has every field of the schemas the API uses", () => {
    for (const [name, schema] of [
      ["ReportRequest", reportRequestSchema],
      ["ReportResponse", reportResponseSchema],
      ["KeylessReportRequest", keylessRequestSchema],
      ["KeylessReportResponse", keylessResponseSchema],
    ] as const) {
      expect(Object.keys(schemas[name]!.properties).sort()).toEqual(
        Object.keys(schema.shape).sort(),
      )
    }
    expect(schemas.ReportRequest!.required).toEqual(["reporter", "text"])
  })

  it("is OpenAPI 3.1 with references that resolve", () => {
    expect(document.openapi).toBe("3.1.0")
    const refs = [
      ...JSON.stringify(document).matchAll(/#\/components\/schemas\/(\w+)/g),
    ].map((match) => match[1]!)
    expect(refs.length).toBeGreaterThan(0)
    for (const ref of refs) expect(schemas[ref]).toBeDefined()
  })
})

describe("reporterTrusted", () => {
  const trusted = { reporter: "kim", reporterTrusted: true, text: "Dark mode" }

  async function allowed() {
    const at = await setup()
    const done = await trustApiKey(test.db, {
      orgId: at.app.orgId,
      app: at.app.slug,
      id: at.keyId,
      by: "Admin",
      now: new Date(),
    })
    expect(done.ok).toBe(true)
    return at
  }

  it("counts with a key that may vouch, also without an address", async () => {
    const { key, keyId } = await allowed()
    const response = await post(key, trusted)
    expect(response.status).toBe(201)
    const body = reportResponseSchema.parse(await response.json())
    expect(body.trusted).toBe(true)
    expect(
      await test.db.report.findUniqueOrThrow({ where: { id: body.id } }),
    ).toMatchObject({ vouchedKeyId: keyId, trust: "anonymous" })
  })

  it("counts nothing with any other key, and says so", async () => {
    const { key } = await setup()
    expect((await post(key, trusted)).status).toBe(403)
    const response = await post(key, { ...trusted, email: "kim@example.org" })
    const body = await response.json()
    expect(body.trusted).toBe(false)
    expect(
      await test.db.report.findUniqueOrThrow({ where: { id: body.id } }),
    ).toMatchObject({ vouchedKeyId: null, vouchedHash: null })
  })

  it("is not assumed, and not for a reply or a text too long", async () => {
    const { key } = await allowed()
    const plain = await (await post(key, report())).json()
    expect(plain).not.toHaveProperty("trusted")
    for (const over of [{ issueId: plain.issue }, { text: "x".repeat(8001) }]) {
      const response = await post(key, { ...report(), ...trusted, ...over })
      expect(response.status).toBe(201)
      expect(await response.json()).toMatchObject({ trusted: false })
    }
  })

  it("keeps an issue of its own, and answers a second try the same", async () => {
    const { key } = await allowed()
    const first = await (await post(key, { ...report(), text: "Same" })).json()
    const send = async () =>
      (await post(key, { ...trusted, text: "Same" }, undefined, "k1")).json()
    const own = await send()
    expect(own).toMatchObject({ outcome: "maybe_duplicate", trusted: true })
    expect(own.issue).not.toBe(first.issue)
    expect(await send()).toEqual(own)
  })
})
