import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { reportKaido } from "@/lib/core/actions/trust"
import { executeAction } from "@/lib/core/contracts/action"
import { setupProgress } from "@/lib/core/orgs/setup-progress"
import { createTestDb, type TestDb } from "@/test/db"
import { makeAdmin, makeApp, makeOrg, makeRepo } from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"

import { kaidoHome } from "./kaido"

describe("reporting a problem with Kaido", () => {
  let test: TestDb
  beforeEach(async () => {
    test = await createTestDb()
    useFakes()
  })
  afterEach(async () => {
    resetOverrides()
    await test.close()
  })

  const report = async (text: string, orgId: string | null = null) =>
    executeAction(
      reportKaido,
      { db: test.db, admin: await makeAdmin(test.db), orgId, now: new Date() },
      { text },
    )

  it("needs an organization", async () => {
    expect(await kaidoHome(test.db)).toBeNull()
    expect(await report("Broken")).toMatchObject({
      ok: false,
      code: "NOT_FOUND",
    })
  })

  it("makes the app with the first report, once, in the first organization", async () => {
    const first = await makeOrg(test.db, { createdAt: new Date(2026, 0, 1) })
    const second = await makeOrg(test.db)
    // Looking makes nothing.
    expect(await kaidoHome(test.db)).toMatchObject({ app: null, fixing: false })
    expect(await test.db.app.count()).toBe(0)

    expect(await report("The menu is broken", second.id)).toMatchObject({
      ok: true,
      number: 1,
      organization: first.slug,
    })
    await test.db.app.updateMany({ data: { name: "Our Kaido" } })
    expect(await report("Add a dark mode", second.id)).toMatchObject({
      number: 2,
      organization: first.slug,
    })
    expect(await test.db.app.findMany()).toMatchObject([
      { orgId: first.id, slug: "kaido", portalEnabled: false },
    ])
    expect(await test.db.report.findFirst()).toMatchObject({
      channel: "admin",
    })
  })

  it("makes one app for two first reports at once", async () => {
    await makeOrg(test.db)
    const both = await Promise.all([report("One thing"), report("Another")])
    expect(both).toMatchObject([{ ok: true }, { ok: true }])
    expect(await test.db.app.count()).toBe(1)
  })

  it("uses an app for Kaido that is there already", async () => {
    await makeOrg(test.db, { createdAt: new Date(2026, 0, 1) })
    const app = await makeApp(test.db, { slug: "kaido", name: "Kaido" })
    await makeRepo(test.db, { appId: app.id })
    expect(await kaidoHome(test.db)).toMatchObject({
      org: { id: app.orgId },
      fixing: true,
    })
    expect(await report("Broken")).toMatchObject({ ok: true })
    expect(await test.db.app.count()).toBe(1)
  })

  it("is not the setup wizard's first app", async () => {
    const org = await makeOrg(test.db)
    await report("Broken")
    expect(await setupProgress(test.db, org.id)).toMatchObject({
      app: null,
      nextStep: 2,
    })
    expect(await setupProgress(test.db, org.id, "kaido")).toMatchObject({
      app: { slug: "kaido" },
    })
    const own = await makeApp(test.db, { orgId: org.id })
    expect(await setupProgress(test.db, org.id)).toMatchObject({
      app: { slug: own.slug },
    })
  })

  it("leaves a product named Kaido to the wizard", async () => {
    const app = await makeApp(test.db, { slug: "kaido" })
    expect(await setupProgress(test.db, app.orgId)).toMatchObject({
      app: { slug: "kaido" },
      nextStep: 3,
    })
  })
})
