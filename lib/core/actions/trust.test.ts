import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

import { createTestDb, type TestDb } from "@/test/db"
import { makeAdmin, makeApp } from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"
import { mcpRequest } from "@/test/mcp"

import { registry } from "./registry"

// What an agent can do about trust, and what it cannot.

vi.mock("@/lib/server/auth", () => ({ getAuth: () => undefined }))

describe("trusted requesters over MCP", () => {
  let test: TestDb
  beforeAll(async () => {
    test = await createTestDb()
  })
  afterAll(async () => {
    resetOverrides()
    await test.close()
  })

  it("has no tool that adds somebody to the list", () => {
    const about = registry
      .map((action) => action.name)
      .filter((name) => name.includes("trusted"))
    expect(about).toEqual([
      "list_trusted_requesters",
      "propose_trusted_requester",
      "remove_trusted_requester",
    ])
  })

  it("has no tool that lets an API key vouch, only one that stops it", () => {
    expect(
      registry
        .map((action) => action.name)
        .filter((name) => /trust.*key|key.*trust/.test(name)),
    ).toEqual(["untrust_api_key"])
  })

  it("proposes without trusting, and says an agent filed a request", async () => {
    const fakes = useFakes()
    fakes.forge.users.set("sam", {
      id: "77",
      login: "sam",
      type: "User",
      avatarUrl: null,
      createdAt: null,
    })
    const app = await makeApp(test.db)
    await test.db.forgeConnection.create({
      data: {
        orgId: app.orgId,
        provider: "github",
        label: "acme",
        installationId: "1",
      },
    })
    await test.db.githubApp.deleteMany()
    const admin = await makeAdmin(test.db)
    const call = (name: string, args: object) =>
      mcpRequest({ db: test.db, admin }, "tools/call", {
        name,
        arguments: args,
      })

    await call("propose_trusted_requester", { login: "sam" })
    const [entry] = await test.db.trustedRequester.findMany()
    expect(entry).toMatchObject({
      githubId: "77",
      proposedViaMcp: true,
      confirmedAt: null,
    })
    await call("remove_trusted_requester", { id: entry!.id })
    expect(
      await test.db.trustedRequester.findFirst({ where: { id: entry!.id } }),
    ).toMatchObject({ removedByName: admin.name })

    await call("propose_trusted_requester", { email: "Ann@Example.org" })
    await call("propose_trusted_requester", { login: "sam", email: "a@b.de" })
    await call("propose_trusted_requester", {})
    expect(
      await test.db.trustedRequester.findMany({ where: { removedAt: null } }),
    ).toMatchObject([
      {
        email: "ann@example.org",
        githubId: null,
        login: null,
        proposedViaMcp: true,
        confirmedAt: null,
      },
    ])

    await call("create_request", { app: app.slug, text: "Add a dark mode" })
    expect(await test.db.report.findFirst()).toMatchObject({
      channel: "admin",
      adminId: admin.id,
      postedVia: "mcp",
    })
  })
})
