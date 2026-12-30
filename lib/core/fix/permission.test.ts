import { fail } from "@kaperkunde/next-kit"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import type { FixerPermission } from "@/lib/core/contracts/fixer"
import { getFixRun } from "@/lib/core/actions/fix"
import { executeAction } from "@/lib/core/contracts/action"
import { overrides } from "@/lib/core/overrides"
import { startPullCare } from "@/lib/core/pulls/care"
import { listOpenPulls } from "@/lib/core/pulls/list"
import { tick as readPulls } from "@/lib/core/pulls/read"
import { PERMISSION, READING_RULE, SAVED_OUTPUT_RULE } from "@/lib/strings/fix"
import { createTestDb, type TestDb } from "@/test/db"
import { makeAdmin, makeIssue, makeOrg, makeReport } from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"
import { pullBench } from "@/test/pulls"

import { askedPermission, goOnWithout } from "./permission"
import { queueFixRun } from "./queue"
import { timelineOf } from "./store"

let test: TestDb
let fakes: ReturnType<typeof useFakes>
const bench = pullBench(
  () => test,
  () => fakes,
)

beforeAll(async () => {
  test = await createTestDb()
})
afterAll(() => test.close())
beforeEach(async () => {
  resetOverrides()
  fakes = useFakes()
  bench.reset()
  await test.db.organization.deleteMany()
  await test.pg.exec("DELETE FROM queue.jobs")
})

const RM: FixerPermission = {
  tool: "Bash",
  wants: "rm -f probe.mjs; pnpm test",
  why: "It deletes a file in the root folder.",
}

async function fixRun() {
  const repo = await bench.repo()
  const { appId } = await test.db.appRepo.findFirstOrThrow({
    where: { repoId: repo.id },
  })
  const issue = await makeIssue(test.db, { appId, status: "fix_running" })
  await makeReport(test.db, { issueId: issue.id })
  const queued = await queueFixRun(test.db, {
    issueId: issue.id,
    repoId: repo.id,
  })
  if (!queued.ok) throw new Error(queued.message)
  await bench.pass()
  const { id } = queued.fixRun
  return {
    orgId: repo.orgId,
    busy: "session_running",
    read: () => test.db.fixRun.findUniqueOrThrow({ where: { id } }),
  }
}

async function pullRun() {
  const repo = await bench.repo()
  bench.open(repo.fullName, 1)
  await startPullCare(test.db, {
    orgId: repo.orgId,
    trigger: "button",
    now: bench.now(),
  })
  await bench.pass()
  return {
    orgId: repo.orgId,
    busy: "running",
    read: () => bench.run(repo.id),
  }
}

type Bench = Awaited<ReturnType<typeof fixRun | typeof pullRun>>

async function session({ read }: Bench) {
  const { sessionId } = await read()
  return fakes.fixer.sessions.get(sessionId!)!
}
/** The session stops on a request, and the scheduler comes round. */
async function stops(at: Bench, permission: FixerPermission) {
  const { sessionId } = await at.read()
  fakes.fixer.set(sessionId!, {
    state: "blocked",
    blockedOn: PERMISSION.waits,
    permission,
  })
  await bench.pass()
}
async function works(at: Bench) {
  const { sessionId } = await at.read()
  fakes.fixer.set(sessionId!, { state: "working" })
  await bench.pass()
}
const events = async (at: Bench) =>
  timelineOf(await at.read()).map((entry) => entry.event)
const count = async (at: Bench, event: string) =>
  (await events(at)).filter((one) => one === event).length

describe.each([
  ["a fix run", fixRun],
  ["a pull request run", pullRun],
])("%s that stops on a permission", (_, begin) => {
  it("declines it, says how to go on, and nobody is asked", async () => {
    const at: Bench = await begin()
    await stops(at, { ...RM, id: "req_1" })
    expect((await session(at)).declined).toEqual([
      { id: "req_1", message: PERMISSION.words },
    ])
    expect(await at.read()).toMatchObject({ state: at.busy, blockedOn: null })
    expect(timelineOf(await at.read()).at(-1)).toMatchObject({
      event: PERMISSION.declined,
      detail: RM.wants,
    })
    await works(at)
    expect(await at.read()).toMatchObject({ state: at.busy })
    expect(await count(at, PERMISSION.asks)).toBe(0)
  })

  it("asks a person the third time, and waits as long as it takes", async () => {
    const at: Bench = await begin()
    for (const id of ["req_1", "req_2", "req_3"]) {
      await stops(at, { ...RM, id })
    }
    expect((await session(at)).declined).toHaveLength(2)
    await bench.pass(600)
    expect(askedPermission(await at.read())).toEqual({
      wants: RM.wants,
      why: RM.why,
    })
    expect(await count(at, PERMISSION.asks)).toBe(1)

    // Allowed in the session: it goes on, and counts anew.
    await works(at)
    expect(await at.read()).toMatchObject({ state: at.busy })
    expect(askedPermission(await at.read())).toBeNull()
    await stops(at, { ...RM, id: "req_4" })
    expect((await session(at)).declined).toHaveLength(3)
  })

  it("goes on without it when a person says so", async () => {
    const at: Bench = await begin()
    const { id: runId } = await at.read()
    const go = (orgId = at.orgId) =>
      goOnWithout(test.db, { orgId, runId, by: "Kim" }, bench.now())
    expect(await go()).toMatchObject({ ok: false, code: "CONFLICT" })
    for (const id of ["req_1", "req_2", "req_3"]) {
      await stops(at, { ...RM, id })
    }
    const other = await makeOrg(test.db)
    expect(await go(other.id)).toMatchObject({ ok: false, code: "NOT_FOUND" })
    expect(await go()).toEqual({ ok: true, runId })
    expect(await at.read()).toMatchObject({ state: at.busy, blockedOn: null })
    expect(await go()).toMatchObject({ ok: false, code: "CONFLICT" })
    await bench.pass()
    expect((await session(at)).declined.at(-1)).toMatchObject({ id: "req_3" })
    expect(await at.read()).toMatchObject({ state: at.busy })
  })

  it("counts one request once, and asks when declining it does not help", async () => {
    const at: Bench = await begin()
    for (let i = 0; i < 4; i++) await stops(at, { ...RM, id: "req_1" })
    expect(await count(at, PERMISSION.declined)).toBe(1)
    expect(await at.read()).toMatchObject({ state: at.busy })
    await bench.pass(5)
    expect(askedPermission(await at.read())).toEqual({
      wants: RM.wants,
      why: PERMISSION.stuck,
    })
  })

  it("goes on where the request was answered already", async () => {
    const at: Bench = await begin()
    overrides.fixer = {
      ...fakes.fixer,
      decline: async () => fail("INVALID", "It was answered already."),
    }
    await stops(at, { ...RM, id: "req_1" })
    await works(at)
    expect(await at.read()).toMatchObject({ state: at.busy, blockedOn: null })
    expect(await count(at, PERMISSION.asks)).toBe(0)
  })

  it("declines where the fixer says nothing of the request", async () => {
    const at: Bench = await begin()
    await stops(at, {})
    await stops(at, {})
    expect((await session(at)).declined).toEqual([
      { message: PERMISSION.words },
      { message: PERMISSION.words },
    ])
    await stops(at, {})
    expect(askedPermission(await at.read())).toEqual({ wants: null, why: null })
  })

  it("counts each kind of request by itself", async () => {
    const at: Bench = await begin()
    await stops(at, { ...RM, id: "req_1" })
    await stops(at, { ...RM, id: "req_2" })
    await stops(at, { tool: "WebFetch", id: "req_3" })
    expect((await session(at)).declined).toHaveLength(3)
    expect(timelineOf(await at.read()).at(-1)).toMatchObject({
      detail: "WebFetch",
    })
  })

  it("cuts a long command short and keeps no secret of it", async () => {
    const at: Bench = await begin()
    const secret = `ghp_${"a".repeat(36)}`
    await stops(at, {
      ...RM,
      wants: `rm -f x\nGH=${secret} ${"pnpm test ".repeat(90)}`,
    })
    const { detail } = timelineOf(await at.read()).at(-1)!
    expect(detail!.length).toBeLessThanOrEqual(300)
    expect(detail).not.toContain("\n")
    expect(detail).not.toContain(secret)
  })
})

describe("where a person sees it", () => {
  it("is on the fix run, for agents too", async () => {
    const at = await fixRun()
    for (const id of ["1", "2", "3"]) await stops(at, { ...RM, id })
    const admin = await makeAdmin(test.db)
    const { id: runId } = await at.read()
    const ctx = { db: test.db, admin, orgId: at.orgId, now: bench.now() }
    expect(
      await executeAction(getFixRun, ctx as never, { runId }),
    ).toMatchObject({
      ok: true,
      run: { state: "blocked", permission: { wants: RM.wants, why: RM.why } },
    })
  })

  it("is on the pull request, in place of another question", async () => {
    const at = await pullRun()
    for (const id of ["1", "2", "3"]) await stops(at, { ...RM, id })
    await readPulls(test.db, bench.now())
    const { items } = await listOpenPulls(test.db, at.orgId)
    expect(items).toMatchObject([
      {
        needsYou: true,
        ask: null,
        fixer: { permission: { wants: RM.wants, why: RM.why } },
      },
    ])
  })
})

it("tells every session how to keep clear of a permission", async () => {
  for (const at of [await fixRun(), await pullRun()]) {
    const { taskText } = await at.read()
    expect(taskText).toContain(
      "Keep scratch files in a temporary folder outside the repository",
    )
    expect(taskText).toContain(SAVED_OUTPUT_RULE)
  }
})

it("tells every session to read only what it needs", async () => {
  for (const at of [await fixRun(), await pullRun()]) {
    const { taskText } = await at.read()
    expect(taskText).toContain(READING_RULE)
  }
})
