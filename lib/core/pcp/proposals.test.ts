import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest"

import { proposeFixerTools } from "@/lib/core/actions/pcp"
import { executeAction } from "@/lib/core/contracts/action"
import { overrides } from "@/lib/core/overrides"
import { resetEnv } from "@/lib/env"
import { pcpErrors } from "@/lib/strings/pcp"
import { createTestDb, type TestDb } from "@/test/db"
import { makeAdmin, makeApp, makeIssue } from "@/test/factories"
import { fakePcp } from "@/test/fake-pcp"
import { resetOverrides } from "@/test/fakes"
import { mcpCall } from "@/test/mcp"

import { appTools, restrictTools } from "./apps"
import { disconnectPcp, finishPcp, startPcp } from "./connection"
import { approveTools, toolProposals } from "./proposals"

/** What an agent asks for over MCP, and what a person's yes does. */

let test: TestDb
let pcp: ReturnType<typeof fakePcp>
let admin: Awaited<ReturnType<typeof makeAdmin>>
let orgId: string
let shop: string
let blog: string
const url = process.env.KAIDO_URL
const setUrl = (value: string | undefined) => {
  process.env.KAIDO_URL = value
  resetEnv()
}

beforeAll(async () => {
  test = await createTestDb()
  admin = await makeAdmin(test.db)
})
afterAll(() => test.close())
beforeEach(async () => {
  resetOverrides()
  pcp = fakePcp()
  overrides.pcp = pcp.fetch
  setUrl("https://kaido.example")
  await test.db.organization.deleteMany()
  const app = await makeApp(test.db)
  orgId = app.orgId
  shop = app.slug
  blog = (await makeApp(test.db, { orgId })).slug
})
afterEach(() => {
  resetOverrides()
  setUrl(url)
})

async function call(name: string, args: object = {}) {
  const { isError, structuredContent, content } = await mcpCall(
    { db: test.db, admin },
    name,
    { ...args },
  )
  return {
    failed: isError ? JSON.stringify(content) : null,
    data: (structuredContent ?? {}) as Record<string, unknown>,
  }
}

/** The way through PCP after the yes. */
async function signIn(yes = true, address = pcp.address) {
  const now = new Date()
  const started = await startPcp(
    test.db,
    { orgId, address, userId: admin.id },
    now,
  )
  if (!started.ok) throw new Error(started.message)
  const { searchParams: query } = pcp.agree(started.url)
  const back = {
    state: query.get("state")!,
    code: yes ? query.get("code") : null,
    iss: query.get("iss"),
    admin,
  }
  expect(await finishPcp(test.db, back, now)).toMatchObject({ ok: true })
}

describe("asking to connect a PCP", () => {
  const ask = (address = "pcp.example/mcp") => call("connect_pcp", { address })

  it("connects nothing and sends nothing, and gives one link", async () => {
    const { data } = await ask()
    expect(data).toEqual({
      state: "waiting",
      address: "https://pcp.example",
      proposal: expect.any(String),
      approvalUrl: `https://kaido.example/settings/pcp/connect/${data.proposal}`,
    })
    expect((await ask("https://pcp.example")).data).toEqual(data)
    expect(pcp.asked).toEqual([])
    expect(await test.db.pcpConnection.count()).toBe(0)
    expect((await call("get_pcp")).data).toMatchObject({
      state: "none",
      waiting: {
        proposal: data.proposal,
        address: "https://pcp.example",
        approvalUrl: data.approvalUrl,
        throughAgent: true,
      },
    })
  })

  it("gives another address another link, and ends the one before", async () => {
    const before = (await ask()).data.proposal
    const after = (await ask("other.example")).data.proposal
    expect(after).not.toBe(before)
    expect(await test.db.pcpProposal.findMany()).toMatchObject([
      { id: after, address: "https://other.example" },
    ])
  })

  it("refuses an address the token could not travel to", async () => {
    expect((await ask("http://pcp.example")).failed).toContain(
      pcpErrors.address,
    )
    setUrl("http://kaido.example")
    expect((await ask()).failed).toContain("KAIDO_URL")
    expect(await test.db.pcpProposal.count()).toBe(0)
  })

  it("is over once it is connected, and has nothing to do then", async () => {
    await ask()
    await signIn()
    expect((await call("get_pcp")).data).toMatchObject({
      state: "connected",
      waiting: null,
    })
    expect((await ask()).data).toMatchObject({
      state: "connected",
      approvalUrl: null,
    })
    expect((await ask("other.example")).failed).toContain(pcpErrors.connected)
  })

  it("is over when the admin says no, here or at the PCP", async () => {
    const { proposal } = (await ask()).data
    expect((await call("discard_pcp_proposal", { proposal })).data).toEqual({
      proposal,
    })
    expect((await call("discard_pcp_proposal", { proposal })).failed).toContain(
      pcpErrors.requestOver,
    )
    await ask()
    await signIn(false)
    expect((await call("get_pcp")).data).toMatchObject({
      state: "none",
      waiting: null,
    })
  })
})

describe("asking for tools", () => {
  const ask = (apps: { app: string; tools?: string[] }[]) =>
    call("propose_fixer_tools", { apps })
  const both = () => [
    { app: shop, tools: ["shop/refund", "docs/find"] },
    { app: blog },
  ]
  const has = async (slug: string) => {
    const now = await appTools(test.db, { orgId, slug })
    return now.ok && [now.enabled, now.allowedTools]
  }
  const nothing = [false, []]
  const yes = (proposal: unknown) =>
    approveTools(test.db, { orgId, proposal: String(proposal) })

  it("needs a PCP", async () => {
    const asked = await executeAction(
      proposeFixerTools,
      { db: test.db, admin, orgId, now: new Date() },
      { apps: both() },
    )
    expect(asked).toMatchObject({ message: pcpErrors.notConnected })
    expect(await test.db.toolProposal.count()).toBe(0)
  })

  describe("of a connected one", () => {
    beforeEach(async () => {
      await signIn()
      for (const slug of [shop, blog]) {
        await restrictTools(test.db, { orgId, slug, off: true }, new Date())
      }
    })

    it("has nothing to give to an app whose fixers may only ask", async () => {
      await makeApp(test.db, { orgId, slug: "fresh" })
      expect(await has("fresh")).toEqual([true, []])
      expect((await ask([{ app: "fresh" }])).data.state).toBe("given")
    })

    it("gives nothing before one yes, and then all of it", async () => {
      const { data } = await ask(both())
      expect(data).toEqual({
        state: "waiting",
        proposal: expect.any(String),
        approvalUrl: `https://kaido.example/settings/pcp/tools/${data.proposal}`,
      })
      // In another order it is the same.
      const again = [
        { app: blog, tools: [] },
        { app: shop, tools: ["docs/find", "shop/refund"] },
      ]
      expect((await ask(again)).data).toEqual(data)
      expect([await has(shop), await has(blog)]).toEqual([nothing, nothing])
      expect((await call("get_fixer_tools", { app: shop })).data).toEqual({
        enabled: false,
        allowedTools: [],
        waiting: [
          {
            proposal: data.proposal,
            tools: ["docs/find", "shop/refund"],
            approvalUrl: data.approvalUrl,
          },
        ],
      })

      expect(await yes(data.proposal)).toEqual({ ok: true })
      expect(await has(shop)).toEqual([true, ["docs/find", "shop/refund"]])
      expect(await has(blog)).toEqual([true, []])
      expect(await yes(data.proposal)).toMatchObject({ code: "NOT_FOUND" })
      expect((await ask(both())).data).toEqual({
        state: "given",
        proposal: null,
        approvalUrl: null,
      })
      const of = { orgId, slug: shop }
      await restrictTools(test.db, { ...of, remove: "docs/find" }, new Date())
      expect((await ask(both())).data.state).toBe("waiting")
    })

    it("shows each app with its tools and what they do", async () => {
      const { proposal } = (await ask(both())).data
      const [shown] = await toolProposals(test.db, { id: String(proposal) })
      const of = (slug: string) => shown!.apps.find((app) => app.slug === slug)!
      expect(of(shop)).toMatchObject({
        enabled: false,
        private: null,
        tools: [
          { tool: "docs/find", tier: "read" },
          { tool: "shop/refund", tier: "write" },
        ],
      })
      expect(of(blog).tools).toEqual([])
    })

    it("refuses what no person may allow for good, or nobody has", async () => {
      pcp.tools.set("docs/wipe", { tier: "destructive" })
      for (const [app, tool] of [
        [shop, "docs/wipe"],
        [shop, "docs/none"],
        [shop, "pcp/memory"],
        ["no-such-app", "docs/find"],
      ] as const) {
        expect((await ask([{ app, tools: [tool] }])).failed).not.toBeNull()
      }
      expect(await test.db.toolProposal.count()).toBe(0)
    })

    it.each([
      ["does more", { tier: "write" as const }],
      ["takes something else", { schema: { type: "object", required: ["a"] } }],
    ])("gives nothing once a tool %s than shown", async (_what, change) => {
      const { proposal } = (await ask(both())).data
      Object.assign(pcp.tools.get("docs/find")!, change)
      expect(await yes(proposal)).toMatchObject({
        message: pcpErrors.requestChanged,
      })
      expect([await has(shop), await has(blog)]).toEqual([nothing, nothing])
      const again = (await ask(both())).data
      expect(again.proposal).not.toBe(proposal)
      expect(await yes(again.proposal)).toEqual({ ok: true })
    })

    it.each(["archived", "deleted"])(
      "ends when one of its apps is %s, also once that is back",
      async (outcome) => {
        if (outcome === "archived") {
          const { id: appId } = await test.db.app.findFirstOrThrow({
            where: { slug: blog },
          })
          await makeIssue(test.db, { appId })
        }
        const { proposal } = (await ask(both())).data
        const other = (await ask([{ app: shop }])).data.proposal
        expect((await call("remove_app", { app: blog })).data).toMatchObject({
          outcome,
        })
        const left = await toolProposals(test.db, { orgId })
        expect(left.map((one) => one.proposal)).toEqual([other])
        if (outcome === "archived") {
          expect((await call("restore_app", { app: blog })).failed).toBeNull()
        }
        expect(await yes(proposal)).toMatchObject({ code: "NOT_FOUND" })
        expect(await has(shop)).toEqual(nothing)
        expect(await yes(other)).toEqual({ ok: true })
      },
    )

    it("is shown and answered whole, or not at all", async () => {
      const { proposal } = (await ask(both())).data
      await test.db.app.updateMany({
        where: { slug: blog },
        data: { archivedAt: new Date() },
      })
      expect(await toolProposals(test.db, { id: String(proposal) })).toEqual([])
      expect(await yes(proposal)).toMatchObject({ code: "NOT_FOUND" })
      expect(await has(shop)).toEqual(nothing)
      expect(await test.db.toolProposal.count()).toBe(0)
    })

    it("still waits when PCP was away at the yes", async () => {
      const { proposal } = (await ask(both())).data
      pcp.down = true
      expect(await yes(proposal)).toMatchObject({ code: "UNAVAILABLE" })
      pcp.down = false
      expect(await yes(proposal)).toEqual({ ok: true })
    })

    it("takes no yes from another organization, or for another connection", async () => {
      const { proposal } = (await ask(both())).data
      const other = await makeApp(test.db)
      expect(
        await approveTools(test.db, {
          orgId: other.orgId,
          proposal: String(proposal),
        }),
      ).toMatchObject({ code: "NOT_FOUND" })
      await disconnectPcp(test.db, orgId, new Date())
      await signIn()
      expect(await yes(proposal)).toMatchObject({ code: "NOT_FOUND" })
      expect(await has(shop)).toEqual(nothing)
    })
  })
})
