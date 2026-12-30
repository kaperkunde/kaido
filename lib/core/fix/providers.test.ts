import { coreOf, fakeHarness } from "@kaperkunde/agent-sessions/conformance"
import { createSessionsMcpServer } from "@kaperkunde/agent-sessions/mcp"
import { createMcpHandler } from "@modelcontextprotocol/server"
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest"

import {
  discardProviderProposal,
  getFixerStatus,
  requestProvider,
  updateProvider,
} from "@/lib/core/actions/fix"
import { executeAction, type AnyAction } from "@/lib/core/contracts/action"
import { overrides } from "@/lib/core/overrides"
import { secretBox } from "@/lib/core/security/secrets"
import { FIXERS } from "@/lib/strings/fixers"
import { createTestDb, type TestDb } from "@/test/db"
import { mcpCall } from "@/test/mcp"
import { makeAdmin, makeFixRun, makeIssue, makeRepo } from "@/test/factories"
import { fakeFixer, resetOverrides, useFakes } from "@/test/fakes"

import { finishFixerLogin, fixerProviders, startFixerLogin } from "./connection"
import { fixerById } from "./fixer"
import {
  chooseHow,
  connectFixer,
  disconnectFixer,
  providerUrl,
  updateFixer,
} from "./providers"
import { fixerChoice } from "./usage"

/** What Kaido would send to a provider's address. */
const reached = vi.hoisted(() => vi.fn())
vi.mock("./reach", async (original) => ({
  ...(await original<object>()),
  reach: reached,
}))

const URL_ = "https://sessions.example.org/mcp"
const now = new Date("2026-12-22T16:30:00Z")
let test: TestDb
let fakes: ReturnType<typeof useFakes>

beforeAll(async () => {
  test = await createTestDb()
})
afterAll(() => test.close())
beforeEach(async () => {
  resetOverrides()
  fakes = useFakes()
  await test.db.fixRun.deleteMany()
  await test.db.fixerConnection.deleteMany()
  await test.db.fixerProposal.deleteMany()
  await test.db.installSettings.deleteMany()
})

/** A provider in memory, behind the protocol's own server. */
function server() {
  const backend = coreOf(fakeHarness().backend)
  const handler = createMcpHandler(() => createSessionsMcpServer(backend), {
    legacy: "stateless",
  })
  return {
    fetch: async (input: Parameters<typeof fetch>[0], init?: RequestInit) =>
      handler.fetch(new Request(input as string, init)),
  }
}
const connect = (token = "token-1", url = URL_) =>
  connectFixer(test.db, { url, token }, now, server())
async function connected() {
  const result = await connect()
  if (!result.ok) throw new Error(result.message)
  overrides.fixers = { [result.id]: fakeFixer() }
  return result.id
}

describe("connecting a provider", () => {
  it("comes last, with nothing private and no unlimited use", async () => {
    const id = await connected()
    const row = await test.db.fixerConnection.findUniqueOrThrow({
      where: { id },
    })
    expect(row).toMatchObject({
      url: URL_,
      position: 1,
      enabled: true,
      privateRepos: false,
      uncapped: false,
      signedIn: true,
      signsIn: false,
    })
    expect(row.tokenBox).not.toContain("token-1")
    expect(secretBox(`fixer:${id}`).open(row.tokenBox!)).toBe("token-1")
    const all = await fixerProviders(test.db, now)
    expect(all.map((one) => one.id)).toEqual(["install", id])
    expect(JSON.stringify(all)).not.toContain(row.tokenBox)
  })

  it("takes a new token for the same address, and keeps the rest", async () => {
    const id = await connected()
    await updateFixer(test.db, id, { privateRepos: true })
    expect(await connect("token-2")).toMatchObject({ ok: true, id })
    const [row] = await test.db.fixerConnection.findMany({ where: { id } })
    expect(row).toMatchObject({ privateRepos: true })
    expect(secretBox(`fixer:${id}`).open(row!.tokenBox!)).toBe("token-2")
  })

  it.each([
    ["token_refused", async () => new Response("no", { status: 401 })],
    ["not_a_provider", async () => new Response("<p>Hello</p>")],
    ["unreachable", async () => new Response("no", { status: 502 })],
    ["unreachable", () => Promise.reject(new TypeError("fetch failed"))],
  ] as const)("refuses one with %s", async (problem, fetch) => {
    const result = await connectFixer(test.db, { url: URL_, token: "t" }, now, {
      fetch,
    })
    expect(result).toMatchObject({
      ok: false,
      message: FIXERS.problems[problem],
    })
    expect(await test.db.fixerConnection.count()).toBe(0)
  })

  it.each([
    ["https://a.example/mcp/", "https://a.example/mcp"],
    ["http://sessions:8080/mcp", "http://sessions:8080/mcp"],
    ["http://10.0.0.5/mcp", "http://10.0.0.5/mcp"],
    ["http://a.example/mcp", null],
    ["http://8.8.8.8/mcp", null],
    ["https://me:secret@a.example/mcp", null],
    ["ftp://a.example", null],
    ["nonsense", null],
    ["http://169.254.1.1/mcp", null],
    ["https://169.254.1.1/mcp", null],
    ["http://2851995905/mcp", null],
    ["https://[fe80::1]/mcp", null],
    ["https://[::ffff:169.254.1.1]/mcp", null],
    ["http://[fd12::5]/mcp", "http://[fd12::5]/mcp"],
  ])("takes %s as %s", (given, url) => {
    expect(providerUrl(given)).toBe(url)
  })
})

describe("a proposed provider", () => {
  const act = async (action: AnyAction, input: object = {}) => {
    const admin = await makeAdmin(test.db)
    const ctx = { db: test.db, admin, orgId: null, now, door: "mcp" as const }
    return executeAction(action, ctx, input)
  }
  const propose = (url = URL_) => act(requestProvider, { url })
  const proposals = async () => {
    const status = await act(getFixerStatus)
    return status.ok ? (status.proposals as object[]) : []
  }

  it("is no provider, and ends once a person connects it", async () => {
    const first = await propose(`${URL_}/`)
    expect(first).toMatchObject({
      ok: true,
      state: "waiting",
      provider: null,
      problem: null,
      approvalUrl: expect.stringMatching(/\/settings\/fixer\/connect\/\w+$/),
    })
    expect(await propose()).toEqual(first)
    expect(await proposals()).toMatchObject([
      { url: URL_, throughAgent: true, problem: null },
    ])
    const ids = (await fixerProviders(test.db, now)).map((one) => one.id)
    expect(ids).toEqual(["install"])

    const id = await connected()
    expect(await proposals()).toEqual([])
    const row = { privateRepos: false, uncapped: false }
    expect(
      await test.db.fixerConnection.findUnique({ where: { id } }),
    ).toMatchObject(row)
  })

  it("says why it could not be connected, and can be discarded", async () => {
    const result = await propose()
    await connectFixer(test.db, { url: URL_, token: "t" }, now, {
      fetch: async () => new Response("no", { status: 401 }),
    })
    expect(await proposals()).toMatchObject([{ problem: "token_refused" }])
    expect(await propose()).toEqual({ ...result, problem: "token_refused" })
    const proposal = result.ok && result.proposal
    expect(await act(discardProviderProposal, { proposal })).toMatchObject({
      ok: true,
    })
    expect(await act(discardProviderProposal, { proposal })).toMatchObject({
      code: "NOT_FOUND",
    })
  })

  it("is only made for a connected one that no longer answers", async () => {
    const id = await connected()
    expect(await propose()).toMatchObject({
      state: "connected",
      provider: id,
      proposal: null,
      approvalUrl: null,
    })
    await updateFixer(test.db, id, { privateRepos: true })
    const fixer = overrides.fixers![id]!
    fixer.status = async () => ({ ok: false, code: "UNAVAILABLE", message: "" })
    expect(await propose()).toMatchObject({ state: "waiting", provider: id })
    expect(await proposals()).toMatchObject([{ provider: id }])

    expect(await connect("token-2")).toMatchObject({ ok: true, id })
    expect(await proposals()).toEqual([])
    expect(
      await test.db.fixerConnection.findUnique({ where: { id } }),
    ).toMatchObject({ privateRepos: true })
  })

  it("is connected over MCP with a person's yes alone, and starts off", async () => {
    const caller = { db: test.db, admin: await makeAdmin(test.db) }
    const call = async (name: string, args = {}) => {
      const { isError, structuredContent } = await mcpCall(caller, name, args)
      return { isError: isError ?? false, data: structuredContent }
    }
    // A token has no place in it, and nothing is kept of one that is sent.
    const refused = await call("connect_fixer_provider", {
      url: URL_,
      token: "token-1",
    })
    expect(refused.isError).toBe(true)
    expect(await test.db.fixerProposal.count()).toBe(0)

    const asked = await call("connect_fixer_provider", { url: URL_ })
    expect(asked.data).toMatchObject({ state: "waiting", provider: null })
    expect(reached).not.toHaveBeenCalled()
    expect(await test.db.fixerConnection.count({ where: { url: URL_ } })).toBe(
      0,
    )

    const result = await connectFixer(
      test.db,
      { url: URL_, token: "token-1", enabled: false },
      now,
      server(),
    )
    if (!result.ok) throw new Error(result.message)
    overrides.fixers = { [result.id]: fakeFixer() }
    const off = { enabled: false, privateRepos: false, uncapped: false }
    const status = await call("get_fixer_status")
    expect(status.data).toMatchObject({
      providers: [
        { id: "install", url: null },
        { id: result.id, url: URL_, state: "ready", ...off },
      ],
      proposals: [],
    })
    expect(JSON.stringify(status.data)).not.toContain("token-1")
    const again = await call("connect_fixer_provider", { url: URL_ })
    expect(again.data).toMatchObject({
      state: "connected",
      provider: result.id,
    })
    // A new token turns nothing on or off.
    await connect("token-2")
    expect(
      await test.db.fixerConnection.findUnique({ where: { id: result.id } }),
    ).toMatchObject(off)
  })

  it("holds no secret, and only so many wait", async () => {
    for (const url of [
      "https://me:secret@a.example/mcp",
      "https://a.example/mcp?token=secret",
    ]) {
      expect(await propose(url)).toMatchObject({ code: "INVALID" })
    }
    expect(await test.db.fixerProposal.count()).toBe(0)
    for (let n = 0; n < 10; n++) await propose(`https://s${n}.example/mcp`)
    expect(await propose()).toMatchObject({ message: FIXERS.manyProposals })
  })
})

describe("the settings", () => {
  it("take back what a person allowed, as an action, and give nothing", async () => {
    const id = await connected()
    await updateFixer(test.db, id, { privateRepos: true, uncapped: true })
    const admin = await makeAdmin(test.db)
    const ctx = { db: test.db, admin, orgId: null, now }
    const set = (change: object) =>
      executeAction(updateProvider, ctx, { provider: id, ...change })
    const row = () =>
      test.db.fixerConnection.findUniqueOrThrow({ where: { id } })
    expect(
      await set({ enabled: false, privateRepos: false, uncapped: false }),
    ).toMatchObject({ ok: true })
    const off = { enabled: false, privateRepos: false, uncapped: false }
    expect(await row()).toMatchObject(off)
    for (const field of ["privateRepos", "uncapped"]) {
      expect(await set({ enabled: true, [field]: true })).toMatchObject({
        code: "INVALID",
        field,
      })
    }
    expect(await row()).toMatchObject(off)
  })

  it("take a maximum in percent, as an action", async () => {
    const id = await connected()
    const admin = await makeAdmin(test.db)
    const ctx = { db: test.db, admin, orgId: null, now }
    const max = async () =>
      (await fixerProviders(test.db, now)).find((one) => one.id === id)
        ?.maxPercent
    expect(await max()).toBe(90)
    const set = (maxPercent: number) =>
      executeAction(updateProvider, ctx, { provider: id, maxPercent })
    expect(await set(60)).toMatchObject({ ok: true })
    for (const wrong of [0, 101, 50.5]) {
      expect(await set(wrong)).toMatchObject({ code: "INVALID" })
    }
    expect(await max()).toBe(60)
  })

  it("keeps an order of all of them, and how one is chosen", async () => {
    const id = await connected()
    expect(await fixerChoice(test.db)).toBe("automatic")
    expect(await chooseHow(test.db, { order: [id] })).toMatchObject({
      ok: false,
      message: FIXERS.wholeOrder,
    })
    expect(
      await chooseHow(test.db, { choice: "order", order: [id, "install"] }),
    ).toEqual({ ok: true, choice: "order" })
    const all = await fixerProviders(test.db, now)
    expect(all.map((one) => one.id)).toEqual([id, "install"])
  })

  it("signs in at the one that is asked for", async () => {
    const id = await connected()
    const other = overrides.fixers![id] as ReturnType<typeof fakeFixer>
    other.signedIn = false
    expect(await startFixerLogin(test.db, id)).toMatchObject({ ok: true })
    expect(await finishFixerLogin(test.db, "good-code", now)).toEqual({
      ok: true,
      state: "ready",
    })
    expect(other.signedIn).toBe(true)
    expect(await startFixerLogin(test.db, "none")).toMatchObject({
      code: "NOT_FOUND",
    })
  })

  it("does not disconnect one that a run is on, nor the server's own", async () => {
    const id = await connected()
    const issue = await makeIssue(test.db)
    const repo = await makeRepo(test.db, { appId: issue.appId })
    const run = await makeFixRun(test.db, {
      issueId: issue.id,
      repoId: repo.id,
      state: "paused",
      fixerId: id,
      sessionId: "s",
    })
    expect(await disconnectFixer(test.db, id)).toMatchObject({
      message: FIXERS.inUse(1),
    })
    expect(await disconnectFixer(test.db, "install")).toMatchObject({
      ok: false,
    })
    await test.db.fixRun.update({
      where: { id: run.id },
      data: { state: "cancelled" },
    })
    expect(await disconnectFixer(test.db, id)).toMatchObject({ ok: true })
    delete overrides.fixers
    expect(await (await fixerById(test.db, id)).poll("s")).toMatchObject({
      code: "NOT_FOUND",
      message: FIXERS.gone,
    })
  })

  it("works with only connected ones", async () => {
    delete overrides.fixer
    expect(await fixerProviders(test.db, now)).toEqual([])
    const id = await connected()
    const all = await fixerProviders(test.db, now)
    expect(all.map((one) => one.id)).toEqual([id])
    expect(fakes.fixer.sessions.size).toBe(0)
  })
})
