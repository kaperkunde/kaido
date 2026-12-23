import { afterAll, describe, expect, it } from "vitest"

import { getDb } from "@/lib/db"
import { makeApp, makeOrg } from "@/test/factories"

import { ingestReport } from "./ingest"

// On a real Postgres: PGlite has one connection, so nothing there overlaps.

describe("a report sent several times at once", () => {
  const db = getDb()
  let orgId: string | undefined
  afterAll(async () => {
    if (orgId) await db.organization.delete({ where: { id: orgId } })
    await db.$disconnect()
  })

  it("is stored once under its key", async () => {
    const stamp = Date.now()
    const org = await makeOrg(db, { slug: `int-send-${stamp}` })
    orgId = org.id
    const app = await makeApp(db, { orgId: org.id, slug: `int-send-${stamp}` })

    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        ingestReport(db, {
          appId: app.id,
          channel: "api",
          text: "Sync fails",
          reporter: { externalId: "u1", email: "u1@example.org" },
          sendKey: "one",
        }),
      ),
    )

    const outcomes = results.map((r) => (r.ok ? r.outcome : r.code))
    expect(outcomes.filter((o) => o === "new")).toHaveLength(1)
    expect(outcomes.filter((o) => o === "already_received")).toHaveLength(4)
    expect(await db.report.count({ where: { appId: app.id } })).toBe(1)
    const issues = await db.issue.findMany({ where: { appId: app.id } })
    expect(issues.map((i) => i.reportCount)).toEqual([1])
  })
})
