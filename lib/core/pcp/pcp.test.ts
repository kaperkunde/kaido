import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest"

import { actions } from "@/lib/core/actions/pcp"
import { registry } from "@/lib/core/actions/registry"
import { startWaitingRun, stopFixRun } from "@/lib/core/fix/control"
import { queueFixRun } from "@/lib/core/fix/queue"
import { scrub } from "@/lib/core/fix/scrub"
import { timelineOf } from "@/lib/core/fix/store"
import { handleTools } from "@/lib/core/fix/tool-call"
import { overrides } from "@/lib/core/overrides"
import { hashToken } from "@/lib/core/security/tokens"
import { resetEnv } from "@/lib/env"
import { PCP, pcpErrors } from "@/lib/strings/pcp"
import { createTestDb, type TestDb } from "@/test/db"
import { makeAdmin, makeIssue, makeReport } from "@/test/factories"
import { fakePcp } from "@/test/fake-pcp"
import { resetOverrides, useFakes } from "@/test/fakes"
import { pullBench } from "@/test/pulls"

import { restrictTools, turnToolsOn } from "./apps"
import {
  allowTool,
  approveCall,
  callsAsked,
  declineCall,
  shownArgs,
} from "./calls"
import {
  disconnectPcp,
  finishPcp,
  pcpToken,
  pcpView,
  readAddress,
  startPcp,
} from "./connection"

/** A fixer that uses the tools of a connected PCP, with a person's yes. */

let test: TestDb
let fakes: ReturnType<typeof useFakes>
let pcp: ReturnType<typeof fakePcp>
let admin: Awaited<ReturnType<typeof makeAdmin>>
const bench = pullBench(
  () => test,
  () => fakes,
)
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
  fakes = useFakes()
  pcp = fakePcp()
  overrides.pcp = pcp.fetch
  bench.reset()
  setUrl("https://kaido.example")
  await test.db.organization.deleteMany()
  await test.db.fixerConnection.deleteMany()
  await test.pg.exec("DELETE FROM queue.jobs")
})
afterEach(() => setUrl(url))

const by = () => ({ userId: admin.id, name: admin.name })

/** The admin's way through PCP, up to the address it sends them back to. */
async function signIn(orgId: string) {
  const started = await startPcp(
    test.db,
    { orgId, address: "pcp.example/mcp", userId: admin.id },
    bench.now(),
  )
  if (!started.ok) throw new Error(started.message)
  const { searchParams: query } = pcp.agree(started.url)
  return {
    state: query.get("state")!,
    code: query.get("code"),
    iss: query.get("iss"),
    admin,
  }
}

async function connect(orgId: string) {
  const done = await finishPcp(test.db, await signIn(orgId), bench.now())
  expect(done).toEqual({ ok: true, declined: false })
}

/** A repository of an app; `on`: connected, and its fixers may ask. */
async function setUp(on = true) {
  const repo = await bench.repo({ parallelFixes: 3 })
  const { app } = await test.db.appRepo.findFirstOrThrow({
    where: { repoId: repo.id },
    include: { app: true },
  })
  const of = { orgId: repo.orgId, slug: app.slug }
  if (on) {
    await connect(repo.orgId)
    await turnToolsOn(test.db, of)
  }
  return { repo, app, of }
}

const read = (id: string) => test.db.fixRun.findUniqueOrThrow({ where: { id } })
const session = async (id: string) =>
  fakes.fixer.sessions.get((await read(id)).sessionId!)!
const keyIn = (task: string) => /kd_tools_[\w-]+/.exec(task)?.[0]

async function fix({ repo, app }: Awaited<ReturnType<typeof setUp>>) {
  const issue = await makeIssue(test.db, {
    appId: app.id,
    status: "fix_running",
  })
  await makeReport(test.db, { issueId: issue.id })
  const queued = await queueFixRun(test.db, {
    issueId: issue.id,
    repoId: repo.id,
  })
  if (!queued.ok) throw new Error(queued.message)
  await bench.pass()
  const { id } = queued.fixRun
  const { task } = (await session(id)).run
  return { id, issue, task, key: keyIn(task) }
}

let caller = 0
async function send(key: string | undefined, body: unknown) {
  const answer = await handleTools(
    test.db,
    new Request("https://kaido.example/api/v1/tools", {
      method: "POST",
      headers: {
        ...(key ? { authorization: `Bearer ${key}` } : {}),
        "x-forwarded-for": `192.0.2.${(caller++ % 250) + 1}`,
      },
      body: JSON.stringify(body),
    }),
  )
  const said = (await answer.json()) as Record<string, string>
  return { status: answer.status, said }
}

const FIND = {
  tool: "docs/find",
  arguments: { query: "limit" },
  why: "The issue names a limit that the code does not have.",
}

async function say(id: string, text: string, branch?: string) {
  fakes.fixer.set((await read(id)).sessionId!, {
    state: "turn_ended",
    branch,
    lastMessage: { text, at: new Date(+bench.now() + 1000).toISOString() },
  })
  await bench.pass()
}

const timeline = async (issueId: string) =>
  (
    await test.db.activityEntry.findMany({
      where: { issueId },
      orderBy: { createdAt: "asc" },
    })
  ).map((entry) => entry.body)

/** A fix that waits for a yes to one call. */
async function waiting(tool = FIND) {
  const at = await setUp()
  const run = await fix(at)
  const { said } = await send(run.key, tool)
  expect(said.state).toBe("waiting")
  await say(run.id, "KAIDO-WAIT: tools\nWhat the limit is.")
  expect(await read(run.id)).toMatchObject({
    state: "queued",
    waitingForTools: true,
    waitNote: "What the limit is.",
  })
  const { orgId } = at.repo
  return {
    ...at,
    ...run,
    orgId,
    callId: said.call!,
    approve: (always = false) =>
      approveCall(
        test.db,
        { orgId, callId: said.call!, always, by: by() },
        bench.now(),
      ),
  }
}

describe("connecting", () => {
  it("takes an address people type, and only one that is encrypted", () => {
    expect(readAddress(" pcp.example/mcp/ ")).toBe("https://pcp.example")
    expect(readAddress("https://pcp.example:8443")).toBe(
      "https://pcp.example:8443",
    )
    expect(readAddress("http://localhost:3000/mcp")).toBe(
      "http://localhost:3000",
    )
    for (const bad of [
      "http://pcp.example",
      "https://user:pass@pcp.example",
      "file:///etc/passwd",
      "",
    ]) {
      expect(readAddress(bad)).toBeNull()
    }
  })

  it("keeps the tokens sealed", async () => {
    const { repo } = await setUp()
    expect(await pcpView(test.db, repo.orgId)).toMatchObject({
      state: "connected",
      address: "https://pcp.example",
      connectedBy: admin.name,
    })
    const row = await test.db.pcpConnection.findFirstOrThrow()
    expect(JSON.stringify(row)).not.toMatch(/pcp_[ar]t_/)
    expect(row).toMatchObject({ stateHash: null, verifierBox: null })
  })

  it("takes a sign-in once, in time, and from the admin who began it", async () => {
    const { repo } = await setUp(false)
    const { orgId } = repo
    const back = await signIn(orgId)
    const other = await makeAdmin(test.db)
    const no = { ok: false, message: pcpErrors.signIn }
    expect(
      await finishPcp(test.db, { ...back, admin: other }, bench.now()),
    ).toMatchObject(no)
    expect(
      await finishPcp(test.db, { ...back, state: "guess" }, bench.now()),
    ).toMatchObject(no)
    const later = new Date(+bench.now() + 31 * 60_000)
    expect(await finishPcp(test.db, back, later)).toMatchObject(no)
    expect(await finishPcp(test.db, back, bench.now())).toMatchObject(no)
    const elsewhere = { ...(await signIn(orgId)), iss: "https://evil.example" }
    expect(await finishPcp(test.db, elsewhere, bench.now())).toMatchObject(no)
    expect(
      await finishPcp(
        test.db,
        { ...(await signIn(orgId)), code: null },
        bench.now(),
      ),
    ).toEqual({ ok: true, declined: true })
    expect((await pcpView(test.db, orgId)).state).toBe("none")
  })

  it("goes nowhere but to the address that was typed", async () => {
    const { repo } = await setUp(false)
    overrides.pcp = (async (input: string | URL | Request, init) => {
      const answer = await pcp.fetch(input, init)
      const text = await answer.text()
      return new Response(
        text.replace(
          "https://pcp.example/oauth/token",
          "https://evil.example/token",
        ),
        answer,
      )
    }) as typeof fetch
    expect(
      await startPcp(
        test.db,
        { orgId: repo.orgId, address: "pcp.example", userId: admin.id },
        bench.now(),
      ),
    ).toMatchObject({ ok: false, message: pcpErrors.elsewhere })
    expect(await test.db.pcpConnection.count()).toBe(0)
  })

  it("renews a token once, however many ask", async () => {
    const { repo } = await setUp()
    const later = new Date(+bench.now() + 60 * 60_000)
    const tokens = await Promise.all(
      [1, 2, 3].map(() => pcpToken(test.db, repo.orgId, later)),
    )
    expect(pcp.renewed).toBe(1)
    expect(new Set(tokens.map((held) => held.ok && held.token)).size).toBe(1)
  })

  it("ends at once from Kaido, also while PCP is away", async () => {
    const { repo } = await setUp()
    expect(await disconnectPcp(test.db, repo.orgId, bench.now())).toEqual({
      ok: true,
      ended: true,
    })
    expect(pcp.connected()).toBe(false)
    await connect(repo.orgId)
    pcp.down = true
    expect(await disconnectPcp(test.db, repo.orgId, bench.now())).toEqual({
      ok: true,
      ended: false,
    })
    expect((await pcpView(test.db, repo.orgId)).state).toBe("none")
  })
})

describe("a fixer", () => {
  it("is told of tools only where a person let it ask", async () => {
    const at = await setUp(false)
    expect((await fix(at)).key).toBeUndefined()
    await connect(at.repo.orgId)
    expect((await fix(at)).key).toBeUndefined()
    await turnToolsOn(test.db, at.of)
    const { id, key, task } = await fix(at)
    expect(task).toContain("https://kaido.example/api/v1/tools")
    const run = await read(id)
    expect(run.taskText).not.toContain(key)
    const row = await test.db.toolKey.findFirstOrThrow()
    expect(row.keyHash).toBe(hashToken(key!))
    expect(scrub(`with ${key}`)).toBe("with [redacted]")
  })

  it("finds the tools of PCP's servers, and never PCP's own", async () => {
    const { key } = await fix(await setUp())
    const { said } = await send(key, { search: "limit" })
    expect(said.tools).toMatch(/^<untrusted-/)
    expect(said.tools).toContain("tool docs/find")
    expect(said.tools).not.toContain("private.md")
    expect((await send(key, { describe: "docs/find" })).said).toMatchObject({
      tier: "read",
      about: expect.stringContaining('Arguments: {"type":"object"}'),
    })
    expect((await send(key, { describe: "docs/none" })).status).toBe(404)
    for (const tool of ["pcp/memory", "memory", "/memories/x"]) {
      expect((await send(key, { ...FIND, tool })).status).toBe(400)
    }
    expect(pcp.ran).toEqual([])
  })

  it("cannot use a key that is wrong, or whose run ended", async () => {
    const { id, key } = await fix(await setUp())
    expect((await send(undefined, FIND)).status).toBe(401)
    expect((await send("kd_tools_guess", FIND)).status).toBe(401)
    await stopFixRun(test.db, id, "Sam", bench.now())
    expect((await send(key, FIND)).status).toBe(401)
    expect(pcp.ran).toEqual([])
  })

  it("starts with no tool allowed: each call waits for a person", async () => {
    const at = await setUp()
    const { id, issue, key } = await fix(at)
    const { said } = await send(key, FIND)
    expect(said).toMatchObject({ state: "waiting", tool: "docs/find" })
    expect(said.next).toContain("KAIDO-WAIT: tools")
    // Sent again: still one card.
    expect((await send(key, FIND)).said.call).toBe(said.call)
    await bench.pass()
    expect(pcp.ran).toEqual([])
    const cards = await callsAsked(test.db, at.repo.orgId, {
      issueId: issue.id,
    })
    expect(cards).toMatchObject([
      {
        tool: "docs/find",
        tier: "read",
        args: '{\n  "query": "limit"\n}',
        why: FIND.why,
        pcpUrl: null,
        runId: id,
      },
    ])
    expect((await timeline(issue.id)).at(-1)).toContain(
      "asks to use docs/find: The issue names a limit",
    )
  })

  it("runs a tool that is allowed for its app, and no other", async () => {
    const at = await setUp()
    expect(await allowTool(test.db, { ...at.of, tool: "docs/find" })).toEqual({
      ok: true,
      allowedTools: ["docs/find"],
    })
    const { key, issue, id } = await fix(at)
    const { said } = await send(key, FIND)
    expect(said).toMatchObject({
      state: "done",
      result: expect.stringMatching(/^<untrusted-[\s\S]*The limit is 40\./),
    })
    expect(pcp.ran).toEqual([{ tool: "docs/find", args: { query: "limit" } }])
    const log = await timeline(issue.id)
    expect(log.at(-2)).toContain("uses docs/find, which is allowed")
    expect(log.at(-1)).toBe("docs/find answered.")
    // What came back is for the session alone.
    expect(log.join()).not.toContain("40")
    expect((await send(key, { ...FIND, tool: "shop/refund" })).said.state).toBe(
      "waiting",
    )
    await stopFixRun(test.db, id, "Sam", bench.now())
    expect(await test.db.toolCall.count({ where: { result: null } })).toBe(2)
  })

  it("shows no secret on the timeline", async () => {
    const { key, issue } = await fix(await setUp())
    const secret = "sk_live_1234567890abcdef"
    await send(key, {
      ...FIND,
      arguments: { query: secret },
      why: `With ${secret}`,
    })
    expect((await timeline(issue.id)).join()).not.toContain(secret)
  })

  it("can do nothing once its app is switched off", async () => {
    const at = await setUp()
    const { key } = await fix(at)
    await send(key, FIND)
    await restrictTools(test.db, { ...at.of, off: true }, bench.now())
    expect(await test.db.toolCall.findFirstOrThrow()).toMatchObject({
      state: "cancelled",
    })
    expect((await send(key, FIND)).status).toBe(403)
  })
})

describe("a run that waits for an answer", () => {
  it("goes on with what a person allowed, once", async () => {
    const run = await waiting()
    await bench.pass(30)
    expect((await read(run.id)).state).toBe("queued")
    expect(await run.approve()).toMatchObject({ ok: true })
    expect(await run.approve()).toMatchObject({ ok: false, code: "CONFLICT" })
    await bench.pass()
    expect(pcp.ran).toEqual([{ tool: "docs/find", args: { query: "limit" } }])
    expect(await read(run.id)).toMatchObject({
      state: "session_running",
      waitingForTools: false,
    })
    const told = (await session(run.id)).messages.at(-1)!
    expect(told).toContain(`docs/find (${run.callId}): it ran.`)
    // Data of a tool never goes in as Kaido's own words.
    expect(told).not.toContain("The limit is 40.")
    expect((await send(run.key, { call: run.callId })).said.result).toContain(
      "The limit is 40.",
    )
    expect((await timeline(run.issue.id)).slice(-2)).toEqual([
      "Allowed docs/find once",
      "docs/find answered.",
    ])
    // The next one asks again.
    expect((await send(run.key, FIND)).said.state).toBe("waiting")
  })

  it("asks no more for a tool that is always allowed", async () => {
    const run = await waiting()
    await run.approve(true)
    await bench.pass()
    expect((await send(run.key, FIND)).said.state).toBe("done")
    expect(pcp.ran).toHaveLength(2)
    await restrictTools(
      test.db,
      { ...run.of, remove: "docs/find" },
      bench.now(),
    )
    expect((await send(run.key, FIND)).said.state).toBe("waiting")
  })

  it("goes on without what a person declined", async () => {
    const run = await waiting()
    await declineCall(
      test.db,
      { orgId: run.orgId, callId: run.callId, by: by() },
      bench.now(),
    )
    await bench.pass()
    expect(pcp.ran).toEqual([])
    expect((await session(run.id)).messages.at(-1)).toContain(
      "a person said no",
    )
    expect(await run.approve()).toMatchObject({ ok: false })
  })

  it("is not answered from another organization", async () => {
    const run = await waiting()
    const { repo } = await setUp(false)
    const other = { orgId: repo.orgId, callId: run.callId, by: by() }
    expect(
      await approveCall(test.db, { ...other, always: true }, bench.now()),
    ).toMatchObject({ ok: false, code: "NOT_FOUND" })
    expect(await declineCall(test.db, other, bench.now())).toMatchObject({
      ok: false,
    })
    expect(await callsAsked(test.db, repo.orgId)).toEqual([])
  })

  it("does not run a tool that became more than what was shown", async () => {
    const run = await waiting()
    pcp.tools.get("docs/find")!.tier = "destructive"
    await run.approve()
    await bench.pass()
    expect(pcp.ran).toEqual([])
    expect(await test.db.toolCall.findFirstOrThrow()).toMatchObject({
      state: "failed",
      result: pcpErrors.changed,
    })
  })

  it("leaves what PCP asks to PCP's own page", async () => {
    pcp.tools.get("docs/find")!.asks = true
    const run = await waiting()
    await run.approve()
    await bench.pass()
    expect(pcp.ran).toEqual([])
    expect(await callsAsked(test.db, run.orgId)).toMatchObject([
      { pcpUrl: "https://pcp.example/permissions/request-1" },
    ])
    await bench.pass()
    expect((await read(run.id)).waitingForTools).toBe(true)
    pcp.answer(true)
    await bench.pass()
    expect(pcp.ran).toHaveLength(1)
    expect((await send(run.key, { call: run.callId })).said).toMatchObject({
      state: "done",
      result: expect.stringContaining("The limit is 40."),
    })
  })

  it("goes on when PCP's owner says no there", async () => {
    pcp.tools.get("docs/find")!.asks = true
    const run = await waiting()
    await run.approve()
    await bench.pass()
    pcp.answer(false)
    await bench.pass()
    expect((await session(run.id)).messages.at(-1)).toContain(
      "a person said no",
    )
  })

  it("takes the question back in PCP when it is stopped", async () => {
    pcp.tools.get("docs/find")!.asks = true
    const run = await waiting()
    await run.approve()
    await bench.pass()
    await stopFixRun(test.db, run.id, "Sam", bench.now())
    await bench.pass()
    expect(pcp.withdrawn).toEqual(["request-1"])
    await bench.pass()
    expect(pcp.withdrawn).toHaveLength(1)
  })

  it("goes on without it when a person says so, or after three days", async () => {
    const first = await waiting()
    await startWaitingRun(test.db, first.id, "Sam", bench.now())
    await bench.pass()
    expect((await read(first.id)).state).toBe("session_running")
    expect((await session(first.id)).messages.at(-1)).toContain(
      "it was cancelled",
    )
    await send(first.key, FIND)
    await say(first.id, "KAIDO-WAIT: tools")
    await bench.pass(3 * 24 * 60)
    await bench.pass()
    expect((await read(first.id)).state).toBe("session_running")
    expect(pcp.ran).toEqual([])
  })

  it.each([
    ["Kaido", (orgId: string) => disconnectPcp(test.db, orgId, bench.now())],
    ["PCP", async () => pcp.revoke()],
  ])("ends when the connection is ended in %s", async (_side, end) => {
    const run = await waiting()
    await end(run.orgId)
    await run.approve()
    await bench.pass()
    await bench.pass()
    expect(pcp.ran).toEqual([])
    expect((await read(run.id)).state).toBe("session_running")
    expect((await pcpView(test.db, run.orgId)).state).not.toBe("connected")
    expect((await send(run.key, FIND)).status).toBe(403)
  })

  it("survives an access token that ran out", async () => {
    const run = await waiting()
    pcp.expire()
    await run.approve()
    await bench.pass()
    expect(pcp.ran).toHaveLength(1)
    expect((await pcpView(test.db, run.orgId)).state).toBe("connected")
  })

  it("does not make a call twice when Kaido stopped during it", async () => {
    const run = await waiting()
    await test.db.toolCall.updateMany({
      data: { state: "running", startedAt: bench.now() },
    })
    await bench.pass(6)
    expect(pcp.ran).toEqual([])
    expect((await send(run.key, { call: run.callId })).said).toMatchObject({
      state: "failed",
      result: expect.stringContaining(pcpErrors.cutOff),
    })
  })

  it("comes before what the session pushed is judged", async () => {
    const { id, key } = await fix(await setUp())
    await send(key, FIND)
    await say(id, "KAIDO-WAIT: tools", "claude/half-done")
    expect(await read(id)).toMatchObject({
      state: "queued",
      waitingForTools: true,
      branch: "claude/half-done",
    })
    expect(fakes.forge.calls.map((call) => call.method)).not.toContain(
      "openPullRequest",
    )
  })

  it("is not begun by a session that asked for nothing", async () => {
    const { id } = await fix(await setUp())
    await say(id, "KAIDO-WAIT: tools")
    expect((await read(id)).waitingForTools).toBe(false)
    expect(
      timelineOf(await read(id)).map((entry) => entry.event),
    ).not.toContain(PCP.waits)
  })
})

describe("who may say yes", () => {
  it("is nobody through an action, so no agent", () => {
    expect(actions.map((action) => action.name)).toEqual([
      "get_pcp",
      "disconnect_pcp",
      "list_tool_calls",
      "decline_tool_call",
      "get_fixer_tools",
      "restrict_fixer_tools",
    ])
    expect(
      registry
        .filter((action) =>
          /(approve|allow)_(tool|call|fixer)|connect_pcp$/.test(action.name),
        )
        .map((action) => action.name),
    ).toEqual(["disconnect_pcp"])
  })

  it("sees what would not show", () => {
    const hidden = { a: "x\u202Ey\u{E0041}z\u3164\u0085" }
    const shown = shownArgs(hidden)
    expect(shown).toContain("x\\u202ey\\udb40\\udc41z")
    expect(JSON.parse(shown)).toEqual(hidden)
  })
})
