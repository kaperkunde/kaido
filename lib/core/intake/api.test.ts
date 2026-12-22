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

import { handleReport, LIMITS, MAX_BODY_BYTES } from "./api"
import { openApiDocument } from "./openapi"
import { reportRequestSchema, reportResponseSchema } from "./schema"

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

const post = (key: string | null, body: unknown, ip = "203.0.113.7") =>
  handleReport(
    test.db,
    new Request("http://localhost:3000/api/v1/reports", {
      method: "POST",
      headers: {
        "x-forwarded-for": ip,
        ...(key ? { authorization: `Bearer ${key}` } : {}),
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
    const huge = await post(key, "x".repeat(MAX_BODY_BYTES + 1))
    expect(huge.status).toBe(413)
    const unknown = await post(key, { ...report(), issueId: 999 })
    expect(unknown.status).toBe(404)
    const anonymous = await post(key, { reporter: "a", text: "Hi" })
    expect(anonymous.status).toBe(403)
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
