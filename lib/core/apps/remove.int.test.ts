import { afterAll, describe, expect, it } from "vitest"

import { getDb } from "@/lib/db"
import { makeApp } from "@/test/factories"

import { removeApp } from "./apps"

// Two connections at once, which PGlite cannot do.

describe("removing an app while a report comes in", () => {
  const db = getDb()
  afterAll(() => db.$disconnect())

  it("waits for the report and archives", async () => {
    const app = await makeApp(db, {
      slug: `int-${Date.now()}`,
      orgId: (
        await db.organization.create({
          data: { slug: `int-${Date.now()}`, name: "Int" },
        })
      ).id,
    })
    try {
      let removed: ReturnType<typeof removeApp> | undefined
      await db.$transaction(async (tx) => {
        const reporter = await tx.reporter.create({
          data: { appId: app.id, externalId: "u1", trust: "anonymous" },
        })
        await tx.report.create({
          data: {
            appId: app.id,
            reporterId: reporter.id,
            channel: "api",
            trust: "anonymous",
            text: "On its way",
          },
        })
        // It must not decide before this is stored.
        removed = removeApp(db, app, new Date())
        await new Promise((resolve) => setTimeout(resolve, 300))
      })
      expect(await removed).toMatchObject({ ok: true, outcome: "archived" })
      expect(await db.report.count({ where: { appId: app.id } })).toBe(1)
    } finally {
      await db.organization.delete({ where: { id: app.orgId } })
    }
  })
})
