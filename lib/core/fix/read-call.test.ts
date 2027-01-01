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

import { resetEnv } from "@/lib/env"
import { createTestDb, type TestDb } from "@/test/db"
import {
  makeAdmin,
  makeApp,
  makeFixRun,
  makeIssue,
  makeRepo,
  makeReport,
} from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"
import { keyFor } from "@/test/run-key"

import { stopFixRun } from "./control"
import { queueFixRun } from "./queue"
import { handleRead } from "./read-call"
import { tick } from "./tick"

/** A fix session that reads Kaido itself. No PCP is connected in any of these. */

let test: TestDb
let fakes: ReturnType<typeof useFakes>
const url = process.env.KAIDO_URL
const setUrl = (value: string | undefined) => {
  process.env.KAIDO_URL = value
  resetEnv()
}

beforeAll(async () => {
  test = await createTestDb()
})
afterAll(() => test.close())
beforeEach(async () => {
  resetOverrides()
  resetRateLimits()
  fakes = useFakes()
  setUrl("https://kaido.example")
  await test.db.organization.deleteMany()
})
afterEach(() => setUrl(url))

type Case = { private?: boolean | null; confidential?: boolean }

/** A fix at work on an issue with a report from somebody not trusted. */
async function running({ private: hidden = true, confidential }: Case = {}) {
  const app = await makeApp(test.db, { rules: "Close spam.", slug: "shop" })
  await test.db.organization.update({
    where: { id: app.orgId },
    data: { rules: "Be kind." },
  })
  const repo = await makeRepo(test.db, { appId: app.id, private: hidden })
  const issue = await makeIssue(test.db, {
    appId: app.id,
    status: "fix_running",
    title: "Own title",
    confidential,
  })
  await makeReport(test.db, { issueId: issue.id, text: "Own report" })
  const queued = await queueFixRun(test.db, {
    issueId: issue.id,
    repoId: repo.id,
  })
  if (!queued.ok) throw new Error(queued.message)
  await tick(test.db, new Date())
  const run = await test.db.fixRun.findUniqueOrThrow({
    where: { id: queued.fixRun.id },
  })
  const { task } = fakes.fixer.sessions.get(run.sessionId!)!.run
  const key = await keyFor(test.db, task)
  const read = (body: unknown) => send(key, body)
  const other = async (
    data: Partial<Parameters<typeof makeIssue>[1]> = {},
    report: object = {},
  ) => {
    const made = await makeIssue(test.db, {
      appId: app.id,
      title: "Other title",
      publicSummary: "Other summary",
      ...data,
    })
    await makeReport(test.db, {
      issueId: made.id,
      text: "Other report, mail eve@example.org",
      ...report,
    })
    await test.db.activityEntry.create({
      data: { issueId: made.id, type: "fixer_comment", body: "Team word" },
    })
    return made
  }
  return { app, repo, issue, run, task, key, read, other }
}

async function send(key: string | undefined, body: unknown) {
  const answer = await handleRead(
    test.db,
    new Request("https://kaido.example/api/v1/read", {
      method: "POST",
      headers: key ? { authorization: `Bearer ${key}` } : {},
      body: JSON.stringify(body),
    }),
  )
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const said = (await answer.json()) as any
  return { status: answer.status, said, text: JSON.stringify(said) }
}

/** The run is for a trusted request from now on. */
const trust = (id: string) =>
  test.db.fixRun.update({
    where: { id },
    data: { trustedPerson: "admin:1" },
  })

/** A report as an admin files it. */
const byAdmin = async () => ({
  channel: "admin" as const,
  adminId: (await makeAdmin(test.db)).id,
  text: "Admin report",
})

describe("the key", () => {
  it("is the run's own, and ends with it", async () => {
    const { run, key, task, issue } = await running()
    expect(task).toContain("  kaido: ")
    expect((await send(undefined, { rules: true })).status).toBe(401)
    expect((await send("kd_ask_nope", { rules: true })).status).toBe(401)
    expect((await send(key, { issue: issue.number })).status).toBe(200)
    await stopFixRun(test.db, run.id, "Sam", new Date())
    expect((await send(key, { issue: issue.number })).status).toBe(401)
  })

  it("takes only the forms there are", async () => {
    const { read } = await running()
    for (const body of [{}, { issue: 0 }, { rules: "all" }, { close: 1 }]) {
      expect((await read(body)).status).toBe(400)
    }
  })
})

describe("an issue", () => {
  it("comes with its reports as untrusted text, and no address", async () => {
    const { read, other } = await running()
    const { number } = await other()
    const { said, text } = await read({ issue: number })
    expect(said).toMatchObject({ number, yours: false, app: "shop" })
    expect(said.title).toMatch(/^<untrusted-\w+ .*>\nOther title\n/)
    expect(said.reports[0].text).toMatch(/^<untrusted-\w+ .*>\nOther report/)
    expect(said.comments[0].text).toContain("Team word")
    expect(text).not.toContain("eve@example.org")
    expect(said.leftOut).toBeUndefined()
  })

  it("of another organization is not there", async () => {
    const { read } = await running()
    const foreign = await makeIssue(test.db, {
      appId: (await makeApp(test.db)).id,
      number: 99,
      title: "Foreign",
    })
    expect((await read({ issue: foreign.number })).status).toBe(404)
    expect((await read({ issues: {} })).text).not.toContain("Foreign")
  })

  it("that is confidential is only for its own session", async () => {
    const { read, other, issue } = await running({ confidential: true })
    const hidden = await other({ confidential: true, title: "Hole" })
    const refused = await read({ issue: hidden.number })
    expect(refused.status).toBe(403)
    expect(refused.text).not.toContain("Hole")
    expect((await read({ sessions: { issue: hidden.number } })).status).toBe(
      403,
    )
    const { said, text } = await read({ issues: { search: "title" } })
    expect(said.matching).toBe(1)
    expect(text).not.toContain("Hole")
    expect((await read({ issue: issue.number })).text).toContain("Own report")
  })

  it("has only its public words where a stranger could get them out", async () => {
    for (const hidden of [false, null]) {
      const { read, other, issue } = await running({ private: hidden })
      const { number } = await other()
      const { said, text } = await read({ issue: number })
      expect(text).toContain("Other title")
      expect(text).toContain("Other summary")
      expect(text).not.toContain("Other report")
      expect(text).not.toContain("Team word")
      expect(said.leftOut).toContain("others may read what you push")
      // Nor does a search tell what a report says.
      const found = await read({ issues: { search: "Other report" } })
      expect(found.said.matching).toBe(0)
      // Its own is in its task already.
      expect((await read({ issue: issue.number })).text).toContain("Own report")
      await test.db.organization.deleteMany()
    }
  })

  it("has no words of the public for a trusted request", async () => {
    const { read, other, run } = await running()
    await trust(run.id)
    const { number } = await other()
    await makeReport(test.db, {
      ...(await byAdmin()),
      issueId: (await test.db.issue.findFirstOrThrow({ where: { number } })).id,
    })
    const mixed = await read({ issue: number })
    expect(mixed.text).not.toMatch(/Other (title|summary|report)/)
    expect(mixed.text).toContain("Admin report")
    expect(mixed.said.leftOut).toContain("1 of 2 reports")
    expect((await read({ issues: {} })).text).not.toContain("Other title")
    const clean = await other({ title: "Clean title" }, await byAdmin())
    expect((await read({ issue: clean.number })).text).toContain("Clean title")
  })

  it("names no private repository beside one that may be public", async () => {
    const { app, read, other } = await running({ private: false })
    const { id, number } = await other()
    const secret = await makeRepo(test.db, {
      appId: app.id,
      fullName: "acme/vault",
      private: true,
    })
    await makeFixRun(test.db, {
      issueId: id,
      repoId: secret.id,
      state: "failed",
      branch: "claude/vault",
    })
    const { said, text } = await read({ issue: number })
    expect(said.fixRuns[0].repository).toBe("another repository")
    expect(text).not.toContain("vault")
  })
})

describe("the list", () => {
  it("has the open ones, or those that a search finds", async () => {
    const { read, other, issue } = await running()
    const done = await other({ status: "closed", closeReason: "fixed" })
    const numbers = async (issues: object) =>
      (await read({ issues })).said.issues.map(
        (row: { number: number }) => row.number,
      )
    expect(await numbers({})).toEqual([issue.number])
    expect(await numbers({ state: "fixing" })).toEqual([issue.number])
    expect(await numbers({ state: "done" })).toEqual([done.number])
    expect(await numbers({ search: "other REPORT" })).toEqual([done.number])
    expect(await numbers({ search: `#${done.number}` })).toEqual([done.number])
    expect(await numbers({ app: "nope" })).toEqual([])
  })
})

it("gives the text of the triage rules, and no other app's", async () => {
  const { app, read } = await running()
  await makeApp(test.db, { orgId: app.orgId, rules: "Not yours." })
  expect((await read({ rules: true })).said).toEqual({
    organization: "Be kind.",
    app: { slug: "shop", rules: "Close spam." },
  })
})

describe("sessions", () => {
  it("come from the provider's connection, and only this organization's", async () => {
    const { app, repo, run, read, other, issue } = await running()
    const second = await other()
    const at = { repoId: repo.id, state: "session_running" as const }
    const extra = await makeFixRun(test.db, {
      ...at,
      issueId: second.id,
      sessionId: "session_b",
    })
    // At another provider, on a confidential issue, and somebody else's.
    await makeFixRun(test.db, {
      ...at,
      issueId: second.id,
      sessionId: "session_c",
      fixerId: "codex",
    })
    await makeFixRun(test.db, {
      ...at,
      issueId: (await other({ confidential: true })).id,
      sessionId: "session_d",
    })
    const foreign = await makeRepo(test.db)
    const { appId } = await test.db.appRepo.findFirstOrThrow({
      where: { repoId: foreign.id },
    })
    await makeFixRun(test.db, {
      ...at,
      repoId: foreign.id,
      issueId: (await makeIssue(test.db, { appId })).id,
      sessionId: "session_e",
    })
    fakes.fixer.set(run.sessionId!, {
      state: "blocked",
      blockedOn: "The session asks a question.",
      summary: "Own words",
    })
    const { said, text } = await read({ sessions: true })
    expect(said.sessions).toHaveLength(2)
    expect(said.sessions).toContainEqual(
      expect.objectContaining({
        work: "fix",
        issue: issue.number,
        yours: true,
        session: {
          state: "blocked",
          blockedOn: "The session asks a question.",
        },
      }),
    )
    expect(said.sessions).toContainEqual(
      expect.objectContaining({
        issue: second.number,
        yours: false,
        session: { state: "gone" },
      }),
    )
    expect(text).not.toContain("Own words")

    // Of one issue, also what is over.
    await test.db.fixRun.update({
      where: { id: extra.id },
      data: { state: "merged", prNumber: 5 },
    })
    await test.db.pullRun.create({
      data: {
        orgId: app.orgId,
        repoId: repo.id,
        prNumber: 5,
        title: "x",
        headRef: "x",
        baseRef: "main",
        startSha: "a",
        headSha: "a",
        trigger: "button",
        state: "merged",
        sessionId: "session_f",
      },
    })
    expect((await read({ sessions: true })).said.sessions).toHaveLength(1)
    const of = await read({ sessions: { issue: second.number } })
    expect(
      of.said.sessions.map((row: { work: string }) => row.work).sort(),
    ).toEqual(["fix", "pull_request"])
  })

  it("say so where the provider does not answer", async () => {
    const { read } = await running()
    fakes.fixer.down = true
    const { said } = await read({ sessions: true })
    expect(said.sessions[0].session).toEqual({ state: "no answer" })
  })
})
