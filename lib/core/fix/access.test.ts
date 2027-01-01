import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest"

import { registry } from "@/lib/core/actions/registry"
import { cardOfIssue } from "@/lib/core/cards/read"
import { overrides } from "@/lib/core/overrides"
import { restrictTools } from "@/lib/core/pcp/apps"
import { allowTool } from "@/lib/core/pcp/calls"
import { disconnectPcp, finishPcp, startPcp } from "@/lib/core/pcp/connection"
import { resetEnv } from "@/lib/env"
import type { Prisma } from "@/lib/generated/prisma/client"
import { ACCESS, ACCESS_WORDS } from "@/lib/strings/access"
import { BRIEF_PUBLIC_RULE } from "@/lib/strings/reads"
import { createTestDb, type TestDb } from "@/test/db"
import { makeAdmin, makeIssue, makeReport } from "@/test/factories"
import { fakePcp } from "@/test/fake-pcp"
import { resetOverrides, useFakes } from "@/test/fakes"
import { pullBench } from "@/test/pulls"
import { mcpCall } from "@/test/mcp"
import { keyFor } from "@/test/run-key"

import { accessAsked, decideAccess } from "./access"
import { handleAccess } from "./access-call"
import { cancelAccess } from "./access-open"
import { startWaitingRun, stopFixRun } from "./control"
import { queueFixRun } from "./queue"
import { timelineOf } from "./store"
import { handleTools } from "./tool-call"
import { MAX_WAIT_MS } from "./waits"
import { topicsHere, topicText } from "./topics"

/** What a fixer asks for beside what it has, with and without a PCP. */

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
afterEach(() => {
  resetOverrides()
  setUrl(url)
})

const by = () => ({ userId: admin.id, name: admin.name })

/** acme/ui is on the app's list, acme/secret on nobody's. */
async function setUp({ withPcp = false, fixedPrivate = true } = {}) {
  const repo = await bench.repo({ parallelFixes: 3 })
  const { app } = await test.db.appRepo.findFirstOrThrow({
    where: { repoId: repo.id },
    include: { app: true },
  })
  await test.db.organization.update({
    where: { id: repo.orgId },
    data: { askUntrusted: false },
  })
  fakes.forge.repositories = [
    { fullName: repo.fullName, private: fixedPrivate, archived: false },
    { fullName: "acme/ui", private: true, archived: false },
    { fullName: "acme/secret", private: true, archived: false },
  ]
  await test.db.appReadRepo.create({
    data: { appId: app.id, fullName: "acme/ui", holds: "Buttons" },
  })
  if (withPcp) {
    const { orgId } = repo
    const started = await startPcp(
      test.db,
      { orgId, address: "pcp.example", userId: admin.id },
      bench.now(),
    )
    if (!started.ok) throw new Error(started.message)
    const { searchParams: query } = pcp.agree(started.url)
    await finishPcp(
      test.db,
      {
        state: query.get("state")!,
        code: query.get("code"),
        iss: query.get("iss"),
        admin,
      },
      bench.now(),
    )
  }
  return { repo, app, orgId: repo.orgId }
}
type At = Awaited<ReturnType<typeof setUp>>

const read = (id: string) => test.db.fixRun.findUniqueOrThrow({ where: { id } })
const sessionOf = async (id: string) =>
  fakes.fixer.sessions.get((await read(id)).sessionId!)!
const keyIn = (task: string) => keyFor(test.db, task)

async function fix(
  { repo, app }: At,
  {
    report = {},
    verdict,
  }: {
    report?: Partial<Parameters<typeof makeReport>[1]>
    verdict?: Partial<Prisma.VerdictUncheckedCreateInput>
  } = {},
) {
  const issue = await makeIssue(test.db, {
    appId: app.id,
    status: "fix_running",
  })
  await makeReport(test.db, { ...report, issueId: issue.id })
  const row =
    verdict &&
    (await test.db.verdict.create({
      data: {
        issueId: issue.id,
        source: "ai",
        kind: "fix",
        repoId: repo.id,
        reasoning: "It follows other code.",
        ...verdict,
      },
    }))
  const queued = await queueFixRun(test.db, {
    issueId: issue.id,
    repoId: repo.id,
    ...(row ? { verdictId: row.id } : {}),
  })
  if (!queued.ok) throw new Error(queued.message)
  await bench.pass()
  const { id } = queued.fixRun
  const { task } = (await sessionOf(id)).run
  return { id, issue, task, key: await keyIn(task) }
}

let caller = 0
const post = (path: string, key: string | undefined, body: unknown) =>
  new Request(`https://kaido.example${path}`, {
    method: "POST",
    headers: {
      ...(key ? { authorization: `Bearer ${key}` } : {}),
      "x-forwarded-for": `192.0.2.${(caller++ % 250) + 1}`,
    },
    body: JSON.stringify(body),
  })

type Said = { name: string; state: string; next: string }
async function send(key: string | undefined, body: unknown) {
  const answer = await handleAccess(test.db, post("/api/v1/access", key, body))
  const said = (await answer.json()) as { access?: Said[] }
  return { status: answer.status, access: said.access ?? [], said }
}
const wants = (...names: string[]) => ({
  repositories: names.map((name) => ({ name, why: `For ${name}.` })),
})
const wantsTool = (name: string) => ({
  tools: [{ name, why: "It looks up the limit." }],
})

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

const cards = (at: At) => accessAsked(test.db, at.orgId)
const idsAsked = async (at: At) =>
  (await cards(at)).flatMap(({ asks }) => asks.map(({ id }) => id))
const decide = async (at: At, yes: boolean, ids?: string[]) =>
  decideAccess(
    test.db,
    { orgId: at.orgId, ids: ids ?? (await idsAsked(at)), yes, by: by() },
    bench.now(),
  )

describe("without a PCP", () => {
  it("says nothing of tools to the session", async () => {
    const { task, key } = await fix(await setUp(), {
      verdict: { tools: [{ tool: "docs/find", why: "x" }] },
    })
    const rules = topicText("access")
    expect(rules).toContain("https://kaido.example/api/v1/access")
    expect(rules).toContain("KAIDO-WAIT: access")
    expect(task).toContain("\n  access: ")
    expect(
      `${task}\n${(await topicsHere(test.db)).map(topicText).join("\n")}`,
    ).not.toMatch(/PCP|\/api\/v1\/tools|server\/tool|KAIDO-WAIT: tools/)
    const { access } = await send(key, wantsTool("docs/find"))
    expect(access).toEqual([
      { name: "docs/find", state: "refused", next: ACCESS_WORDS.noTools },
    ])
    expect(await test.db.accessRequest.count()).toBe(0)
    expect(pcp.asked).toEqual([])
  })

  it("gives what the app's list covers at once, and says so on the issue", async () => {
    const at = await setUp()
    const { id, issue, key } = await fix(at)
    const { access } = await send(key, wants("Acme/UI"))
    expect(access).toEqual([
      { name: "acme/ui", state: "granted", next: ACCESS_WORDS.clone },
    ])
    expect((await read(id)).reads).toMatchObject([{ repo: "acme/ui" }])
    expect((await timeline(issue.id)).join()).toContain("gets acme/ui")
    expect(await cards(at)).toEqual([])
    // It cloned it: nothing is left to do for it.
    await send(key, { cloned: ["acme/ui"] })
    expect((await send(key, {})).access[0]!.next).toBe(ACCESS_WORDS.read)
    // The same again is no new request.
    await send(key, wants("acme/ui"))
    expect(await test.db.accessRequest.count()).toBe(1)
  })

  it("never gives one by itself on a stranger's word", async () => {
    const at = await setUp()
    const { id, key } = await fix(at, {
      report: { trust: "anonymous" },
    })
    const { access } = await send(key, wants("acme/ui"))
    expect(access[0]!.state).toBe("waiting")
    expect((await read(id)).reads).toEqual([])
  })

  it("gives a public one that is on no list, and starts with it", async () => {
    const at = await setUp()
    fakes.forge.repositories!.push({
      fullName: "acme/server",
      private: false,
      archived: false,
    })
    // Nobody decided on this fix, so its reads are looked at again.
    const { id, issue, key } = await fix(at, { verdict: {} })
    const { access } = await send(key, wants("acme/server"))
    expect(access[0]).toMatchObject({
      state: "granted",
      next: ACCESS_WORDS.clone,
    })
    expect(await cards(at)).toEqual([])
    expect((await timeline(issue.id)).join()).toContain("which is public")

    // It could not clone it.
    const before = (await read(id)).sessionId
    fakes.forge.branches.add(`${at.repo.fullName}:claude/task-1`)
    await say(id, "KAIDO-WAIT: access\nThe server.", "claude/task-1")
    await bench.pass()
    await bench.pass()
    expect((await read(id)).sessionId).not.toBe(before)
    expect((await sessionOf(id)).run.readRepos).toEqual(["acme/server"])
  })

  it("starts a new session with one that the first could not clone itself", async () => {
    const at = await setUp()
    fakes.forge.repositories!.find(
      (row) => row.fullName === "acme/ui",
    )!.private = false
    await test.db.appReadRepo.updateMany({
      data: { appId: null, orgId: at.orgId },
    })
    // A stranger's report changes nothing: the task named it.
    const { id, key } = await fix(at, { report: { trust: "anonymous" } })
    expect((await sessionOf(id)).run.readRepos).toBeUndefined()
    expect((await sessionOf(id)).run.task).toContain("`acme/ui` (public)")
    const { access } = await send(key, wants("acme/ui"))
    expect(access).toEqual([
      { name: "acme/ui", state: "granted", next: ACCESS_WORDS.clone },
    ])

    const before = (await read(id)).sessionId
    fakes.forge.branches.add(`${at.repo.fullName}:claude/task-1`)
    await say(id, "KAIDO-WAIT: access\nThe buttons.", "claude/task-1")
    await bench.pass()
    await bench.pass()
    expect((await read(id)).sessionId).not.toBe(before)
    expect((await sessionOf(id)).run.readRepos).toEqual(["acme/ui"])
  })

  it("asks about a public one where a stranger has a word", async () => {
    const at = await setUp()
    fakes.forge.repositories!.push({
      fullName: "acme/server",
      private: false,
      archived: false,
    })
    const { id, key } = await fix(at, { report: { trust: "anonymous" } })
    const { access } = await send(key, wants("acme/server"))
    expect(access[0]!.state).toBe("waiting")
    expect((await read(id)).reads).toEqual([])
  })

  it("asks before a private one goes beside a public one", async () => {
    const at = await setUp({ fixedPrivate: false })
    const { key } = await fix(at)
    expect((await send(key, wants("acme/ui"))).access[0]!.state).toBe("waiting")
  })

  /** The organization has it, for another app. */
  const linkSecret = async (at: At) =>
    test.db.repo.create({
      data: {
        orgId: at.orgId,
        connectionId: at.repo.connectionId,
        fullName: "acme/secret",
        holds: "The vault",
      },
    })

  it("gives a private one of the organization beside a private one, and keeps it", async () => {
    const at = await setUp()
    await linkSecret(at)
    const { id, issue, key } = await fix(at, { verdict: {} })
    const { access } = await send(key, wants("acme/secret"))
    expect(access[0]!.state).toBe("granted")
    expect((await timeline(issue.id)).join()).toContain("which is private")

    fakes.forge.branches.add(`${at.repo.fullName}:claude/task-1`)
    await say(id, "KAIDO-WAIT: access\nThe vault.", "claude/task-1")
    await bench.pass()
    await bench.pass()
    expect((await sessionOf(id)).run.readRepos).toEqual(["acme/secret"])
  })

  it("asks for that beside a public one, or on a stranger's word", async () => {
    const open = await setUp({ fixedPrivate: false })
    await linkSecret(open)
    const first = await fix(open)
    expect((await send(first.key, wants("acme/secret"))).access[0]!.state).toBe(
      "waiting",
    )

    const closed = await setUp()
    await linkSecret(closed)
    const second = await fix(closed, { report: { trust: "anonymous" } })
    expect(
      (await send(second.key, wants("acme/secret"))).access[0]!.state,
    ).toBe("waiting")
  })

  it("tells the session which repositories there are", async () => {
    const at = await setUp({ fixedPrivate: false })
    await linkSecret(at)
    fakes.forge.repositories.push({
      fullName: "acme/server",
      private: false,
      archived: false,
      description: "Answers calls",
    })
    await test.db.repo.create({
      data: {
        orgId: at.orgId,
        connectionId: at.repo.connectionId,
        fullName: "acme/server",
      },
    })
    const names = async (key: string | undefined) => {
      const { said } = await send(key, { list: true })
      return (said as { repositories?: object[] }).repositories
    }
    const ours = await fix(at)
    expect(topicText("access")).toContain('{"list": true}')
    expect(ours.task).toContain(BRIEF_PUBLIC_RULE)
    expect(await names(ours.key)).toEqual([
      { name: "acme/ui", private: true, holds: "Buttons", apps: [] },
      { name: "acme/secret", private: true, holds: "The vault", apps: [] },
      { name: "acme/server", private: false, holds: "Answers calls", apps: [] },
    ])
    // It asked for nothing.
    expect(await test.db.accessRequest.count()).toBe(0)

    const theirs = await fix(at, { report: { trust: "anonymous" } })
    expect(await names(theirs.key)).toEqual([
      { name: "acme/ui", private: true, holds: "Buttons" },
      { name: "acme/server", private: false, holds: "Answers calls" },
    ])
  })

  it("does not say yes to what cannot be seen, or is there", async () => {
    const at = await setUp()
    const { key } = await fix(at)
    const { access } = await send(key, wants("acme/none", at.repo.fullName))
    expect(access.map(({ state }) => state)).toEqual(["unknown", "has"])
    expect((await send(key, wants("not a name"))).status).toBe(400)
    expect((await send("kd_ask_guess", {})).status).toBe(401)
    expect((await send(undefined, {})).status).toBe(401)
  })

  it("asks for all on one card, while the session works on", async () => {
    const at = await setUp({ fixedPrivate: false })
    const { id, issue, key } = await fix(at)
    await send(key, wants("acme/ui"))
    await send(key, wants("acme/secret"))
    expect((await read(id)).state).toBe("session_running")
    expect(await cards(at)).toHaveLength(1)

    const card = (await cardOfIssue(
      test.db,
      at.orgId,
      issue.number,
      bench.now(),
    ))!
    expect(card.state.says).toBe("access")
    expect(card.question).toBe(ACCESS.question(true))
    expect(card.summary).toContain("acme/ui, acme/secret")
    expect(card.answers.map(({ label }) => label)).toEqual([
      ACCESS.allowAll,
      ACCESS.oneByOne,
      ACCESS.dontAllow,
    ])
    const { confirm } = card.answers[0] as { confirm: { text: string } }
    expect(confirm.text).toContain("acme/secret: For acme/secret.")
    expect(confirm.text).toContain("may be private")
  })

  it("hears of a yes and a no in the session it has", async () => {
    const at = await setUp()
    const { issue, key } = await fix(at)
    await send(key, wants("acme/secret"))
    expect(await decide(at, true)).toMatchObject({ ok: true })
    expect((await send(key, {})).access).toEqual([
      { name: "acme/secret", state: "granted", next: ACCESS_WORDS.clone },
    ])
    expect((await timeline(issue.id)).at(-1)).toBe(
      ACCESS.activity.allowed(["acme/secret"]),
    )
    // Once answered it is not asked again.
    expect(await decide(at, true, ["x"])).toMatchObject({ ok: false })

    const other = await fix(at)
    await send(other.key, wants("acme/secret"))
    await decide(at, false)
    expect((await send(other.key, wants("acme/secret"))).access[0]).toEqual({
      name: "acme/secret",
      state: "declined",
      next: ACCESS_WORDS.declined,
    })
    expect((await read(other.id)).reads).toEqual([])
  })

  it("goes on in a new session that has the repository", async () => {
    const at = await setUp()
    const { id, key } = await fix(at)
    const before = (await read(id)).sessionId!
    await send(key, wants("acme/secret"))
    fakes.forge.branches.add(`${at.repo.fullName}:claude/task-1`)
    await say(id, "KAIDO-WAIT: access\nThe rules in there.", "claude/task-1")
    const waits = await read(id)
    expect(waits).toMatchObject({
      state: "queued",
      waitingForTools: true,
      waitNote: "The rules in there.",
    })
    expect(timelineOf(waits).at(-1)!.event).toBe(ACCESS.waits)
    await bench.pass()
    expect((await read(id)).waitingForTools).toBe(true)

    await decide(at, true)
    await bench.pass()
    await bench.pass()
    const after = await read(id)
    expect(after.state).toBe("session_running")
    expect(after.sessionId).not.toBe(before)
    const { run } = await sessionOf(id)
    expect(run.readRepos).toEqual(["acme/secret"])
    expect(run.task).toContain(`acme/secret: ${ACCESS_WORDS.read}`)
    expect(run.task).toContain("claude/task-1")
    expect(run.task).not.toMatch(/PCP/)
    expect(await test.db.accessRequest.findFirstOrThrow()).toMatchObject({
      inSession: true,
    })
  })

  it("starts anew only once for one that is gone by then", async () => {
    const at = await setUp()
    const { id, key } = await fix(at)
    await send(key, wants("acme/ui"))
    fakes.forge.repositories = fakes.forge.repositories.filter(
      ({ fullName }) => fullName !== "acme/ui",
    )
    await say(id, "KAIDO-WAIT: access\nThe rules.")
    await bench.pass()
    await bench.pass()
    const next = (await read(id)).sessionId
    expect((await sessionOf(id)).run.readRepos ?? []).toEqual([])
    expect(await test.db.accessRequest.findFirstOrThrow()).toMatchObject({
      state: "cancelled",
    })
    await say(id, "KAIDO-WAIT: access\nThe rules.")
    expect((await read(id)).sessionId).toBe(next)
  })

  it("goes on in its own session after a no, or after too long", async () => {
    const at = await setUp()
    const { id, key } = await fix(at)
    const before = (await read(id)).sessionId
    await send(key, wants("acme/secret"))
    await say(id, "KAIDO-WAIT: access\nThe rules.")
    await bench.pass(MAX_WAIT_MS / 60_000 + 1)
    await bench.pass()
    expect(await read(id)).toMatchObject({
      waitingForTools: false,
      sessionId: before,
    })
    expect(await test.db.accessRequest.findFirstOrThrow()).toMatchObject({
      state: "cancelled",
    })
  })

  it("asks nobody any more once the run went on or ended", async () => {
    const at = await setUp()
    const one = await fix(at)
    await send(one.key, wants("acme/secret"))
    await stopFixRun(test.db, one.id, "Sam", bench.now())
    expect(await cards(at)).toEqual([])
    expect((await send(one.key, {})).status).toBe(401)

    const two = await fix(at)
    await send(two.key, wants("acme/secret"))
    await say(two.id, "KAIDO-WAIT: access\nThe rules.")
    await startWaitingRun(test.db, two.id, "Sam", bench.now())
    expect(await cards(at)).toEqual([])

    const three = await fix(at)
    await send(three.key, wants("acme/secret"))
    await say(three.id, "KAIDO-ABANDON: not_a_bug\nIt works as meant.")
    expect(await cards(at)).toEqual([])
  })

  // An agent's call can wait for its owner's yes while the fixer works on.
  it("refuses a no that comes too late, and logs which way", async () => {
    const at = await setUp({ fixedPrivate: false })
    const { id, key } = await fix(at)
    await send(key, wants("acme/secret"))
    const shown = await idsAsked(at)
    expect(shown).toHaveLength(1)
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const decline = (ids: string[]) =>
      mcpCall({ db: test.db, admin }, "decline_access", { ids })
    try {
      // Its turn ended.
      await cancelAccess(test.db, id, bench.now())
      expect((await decline(shown)).isError).toBe(true)
      // It asked again, which is a new request.
      await send(key, wants("acme/secret"))
      expect((await decline(shown)).isError).toBe(true)
      const now = await idsAsked(at)
      expect((await decline(now)).structuredContent).toEqual({ ids: now })
      expect(warn.mock.calls.map(([, line]) => line as unknown)).toMatchObject([
        { tool: "decline_access", code: "conflict" },
        { tool: "decline_access", code: "not_found" },
      ])
    } finally {
      warn.mockRestore()
    }
  })

  it("notes on the issue what triage picked, and tells of a change", async () => {
    const at = await setUp()
    const { issue, task } = await fix(at, {
      verdict: {
        reads: [
          { repo: "acme/ui", why: "Its rules.", private: true, changes: true },
        ],
      },
    })
    expect((await timeline(issue.id)).join("\n")).toContain(
      ACCESS.activity.read("acme/ui", true, "Its rules."),
    )
    expect(task).toContain(
      "Triage expects that a part of this issue belongs there",
    )
  })

  it("gives a private one only to a session where it may be", async () => {
    const at = await setUp({ fixedPrivate: false })
    const allow = (id: string, privateRepos: boolean) =>
      test.db.fixerConnection.upsert({
        where: { id },
        create: { id, privateRepos, enabled: true, uncapped: true },
        update: { privateRepos },
      })
    const { id, key } = await fix(at)
    await allow("install", false)
    // No other session could have it either.
    const asked = await send(key, wants("acme/secret"))
    expect(asked.access[0]).toMatchObject({
      state: "refused",
      next: ACCESS_WORDS.publicOnly,
    })
    expect(await cards(at)).toEqual([])

    await allow("other", true)
    await send(key, wants("acme/secret"))
    await decide(at, true)
    const said = async () => (await send(key, {})).access[0]!.next
    expect(await said()).toBe(ACCESS_WORDS.elsewhere)
    // A new session still gets it.
    await send(key, { cloned: ["acme/secret"] })
    expect(await said()).toBe(ACCESS_WORDS.elsewhere)
    await say(id, "KAIDO-WAIT: access\nThe rules.")
    await bench.pass()
    expect((await read(id)).sessionId).toBeNull()
  })

  it("lets a session clone a public one at any provider", async () => {
    const at = await setUp({ fixedPrivate: false })
    fakes.forge.repositories.push({
      fullName: "acme/open",
      private: false,
      archived: false,
    })
    const { key } = await fix(at)
    await test.db.fixerConnection.upsert({
      where: { id: "install" },
      create: { id: "install", privateRepos: false },
      update: { privateRepos: false },
    })
    await send(key, wants("acme/open"))
    await decide(at, true)
    expect((await send(key, {})).access[0]!.next).toBe(ACCESS_WORDS.clone)
    await send(key, { cloned: ["acme/open"] })
    expect((await send(key, {})).access[0]!.next).toBe(ACCESS_WORDS.read)
  })

  it("lets no action of the registry allow anything", () => {
    const names = registry.map(({ name }) => name)
    expect(names).toEqual(
      expect.arrayContaining(["list_access_requests", "decline_access"]),
    )
    expect(
      names.filter((name) => /(allow|approve|grant)_access/.test(name)),
    ).toEqual([])
  })
})

describe("with a PCP", () => {
  const callTool = async (key: string | undefined, tool: string) => {
    const answer = await handleTools(
      test.db,
      post("/api/v1/tools", key, {
        tool,
        arguments: { query: "x" },
        does: "z",
        why: "y",
      }),
    )
    return (await answer.json()) as { state: string }
  }

  it("asks for what triage names before the fixer starts", async () => {
    const at = await setUp({ withPcp: true })
    pcp.tools.set("shop/drop", { tier: "destructive" })
    await allowTool(test.db, {
      orgId: at.orgId,
      slug: at.app.slug,
      tool: "docs/find",
    })
    const named = ["docs/find", "shop/refund", "shop/drop", "shop/none"]
    const { issue, task } = await fix(at, {
      verdict: { tools: named.map((tool) => ({ tool, why: "The limit." })) },
    })
    expect(task).toContain(`- docs/find: ${ACCESS_WORDS.use}`)
    expect(task).toContain(`- shop/refund: ${ACCESS_WORDS.waiting}`)
    expect(task).toContain(`- shop/drop: ${ACCESS_WORDS.eachTime}`)
    expect(task).not.toContain("shop/none")
    expect(pcp.ran).toEqual([])
    const [card] = await cards(at)
    expect(card!.asks.map(({ name }) => name)).toEqual(["shop/refund"])
    const said = (await timeline(issue.id)).join("\n")
    expect(said).toContain("gets docs/find")
    expect(said).toContain("asks for shop/refund")
  })

  it("runs a tool that a person gave this run, and no other run", async () => {
    const at = await setUp({ withPcp: true })
    const one = await fix(at)
    await send(one.key, wantsTool("shop/refund"))
    expect((await callTool(one.key, "shop/refund")).state).toBe("waiting")
    await decide(at, true)
    expect((await callTool(one.key, "shop/refund")).state).toBe("done")
    expect(pcp.ran).toHaveLength(1)

    const two = await fix(at)
    expect((await callTool(two.key, "shop/refund")).state).toBe("waiting")
    // What it does is not what was allowed.
    pcp.tools.set("shop/refund", {
      tier: "write",
      schema: { type: "object", properties: { all: { type: "boolean" } } },
    })
    expect((await callTool(one.key, "shop/refund")).state).toBe("waiting")
  })

  it("takes a yes only for the request that the card showed", async () => {
    const at = await setUp({ withPcp: true })
    pcp.tools.set("shop/refund", { tier: "read" })
    const { id, key } = await fix(at)
    await send(key, wantsTool("shop/refund"))
    const shown = await idsAsked(at)
    await cancelAccess(test.db, id, bench.now())
    pcp.tools.set("shop/refund", { tier: "write" })
    await send(key, wantsTool("shop/refund"))
    expect(await decide(at, true, shown)).toMatchObject({ ok: false })
    expect((await cards(at))[0]!.asks).toMatchObject([{ tier: "write" }])
    expect((await callTool(key, "shop/refund")).state).toBe("waiting")
    expect(await decide(at, true)).toMatchObject({ ok: true })
    expect((await callTool(key, "shop/refund")).state).toBe("done")
  })

  it("gives nothing in advance on a stranger's word", async () => {
    const at = await setUp({ withPcp: true })
    await allowTool(test.db, {
      orgId: at.orgId,
      slug: at.app.slug,
      tool: "docs/find",
    })
    const { key } = await fix(at, { report: { trust: "anonymous" } })
    const { access } = await send(key, wantsTool("docs/find"))
    expect(access[0]!.state).toBe("each_time")
    expect(await cards(at)).toEqual([])
  })

  it.each([
    [
      "the app's switch",
      (at: At) =>
        restrictTools(
          test.db,
          { orgId: at.orgId, slug: at.app.slug, off: true },
          bench.now(),
        ),
    ],
    [
      "the connection",
      (at: At) => disconnectPcp(test.db, at.orgId, bench.now()),
    ],
  ])("takes tools back with %s, and leaves repositories", async (_, end) => {
    const at = await setUp({ withPcp: true })
    const { key } = await fix(at)
    await send(key, { ...wants("acme/secret"), ...wantsTool("shop/refund") })
    expect((await cards(at))[0]!.asks).toHaveLength(2)
    await end(at)
    expect((await cards(at))[0]!.asks).toMatchObject([
      { kind: "repository", name: "acme/secret" },
    ])
    expect((await send(key, wantsTool("shop/refund"))).access[0]!.next).toBe(
      ACCESS_WORDS.noTools,
    )
  })
})
