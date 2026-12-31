import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { tick } from "@/lib/core/fix/tick"
import { resetEnv } from "@/lib/env"
import { createTestDb, type TestDb } from "@/test/db"
import {
  makeAdmin,
  makeApp,
  makeIssue,
  makeOrg,
  makeReport,
  makeRepo,
} from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"

import { handleTriageDocs, newDocsCall } from "./docs"
import { DUPLICATE_BRIEF, HOLD_BRIEF, HUMAN_REVIEW_BRIEF } from "./prompt"
import { lookAt, startReviewRun } from "./run"
import { shortTold, triageTask } from "./session-task"

/** What a triage session looks up in place of a task that holds it all. */

const url = process.env.KAIDO_URL
let test: TestDb
let adminId: string
let fixer: ReturnType<typeof useFakes>["fixer"]

beforeAll(async () => {
  process.env.KAIDO_URL = "https://kaido.example"
  resetEnv()
  test = await createTestDb()
  adminId = (await makeAdmin(test.db)).id
})
afterAll(async () => {
  process.env.KAIDO_URL = url
  resetEnv()
  await test.close()
})
beforeEach(async () => {
  resetOverrides()
  ;({ fixer } = useFakes())
  await test.db.reviewRun.deleteMany()
})

/** One issue of an app whose organization has all that a topic can hold. */
async function setUp() {
  const org = await makeOrg(test.db, {
    triageBy: "sessions",
    rules: "Merge small fixes.",
    fixInstructions: "Buttons are blue.",
  })
  const app = await makeApp(test.db, { orgId: org.id })
  const repo = await makeRepo(test.db, {
    appId: app.id,
    rulesChooseDelivery: true,
    targetBranch: "main",
  })
  const other = await makeApp(test.db, { orgId: org.id })
  const elsewhere = await makeRepo(test.db, { appId: other.id })
  const issue = await makeIssue(test.db, { appId: app.id, reportCount: 1 })
  await makeReport(test.db, {
    issueId: issue.id,
    text: "The export fails",
    channel: "admin",
    adminId,
  })
  return { org, repo, elsewhere, issue }
}

const read = (token: string | null, topic: string) =>
  handleTriageDocs(
    test.db,
    new Request(`https://kaido.example/api/v1/triage/${topic}`, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
    }),
    topic,
  )

async function started() {
  const world = await setUp()
  await startReviewRun(test.db, { orgId: world.org.id, trigger: "manual" })
  await tick(test.db, new Date())
  const task = [...fixer.sessions.values()].at(-1)!.run.task
  return { ...world, task, token: /kd_triage_[\w-]+/.exec(task)![0] }
}

describe("a triage session at an install it can reach", () => {
  it("is told what to look up, and not what that holds", async () => {
    const { task, repo, elsewhere } = await started()
    expect(task).toContain("https://kaido.example/api/v1/triage/<topic>")
    expect(task).toContain("Merge small fixes.")
    expect(task).toContain("The export fails")
    expect(task).toContain(repo.id)
    // Its name alone, so that the session knows that there is something.
    expect(task).toContain(elsewhere.fullName)
    expect(task).not.toContain(elsewhere.id)
    expect(task).not.toContain("Buttons are blue.")
    expect(task).not.toContain(HUMAN_REVIEW_BRIEF)
  })

  it("reads each topic that its task names, and changes nothing", async () => {
    const { task, token, elsewhere } = await started()
    const text = async (topic: string) => {
      expect(task).toContain(`\n- ${topic}: `)
      const response = await read(token, topic)
      expect(response.status).toBe(200)
      return response.text()
    }
    const before = await test.db.triageSession.findFirstOrThrow()
    expect(await text("duplicate")).toContain(DUPLICATE_BRIEF)
    expect(await text("hold")).toContain(HOLD_BRIEF)
    const card = await text("human_review")
    expect(card).toContain(HUMAN_REVIEW_BRIEF)
    expect(card).toContain('"recommended"')
    expect(await text("repositories")).toContain(elsewhere.fullName)
    expect(await text("fixer_instructions")).toContain("Buttons are blue.")
    expect(await text("delivery")).toContain("merge_dev")
    expect((await read(token, "constructor")).status).toBe(404)
    expect(await test.db.triageSession.findFirstOrThrow()).toEqual(before)
  })

  it("reads nothing with another token, or once its session is over", async () => {
    const { token } = await started()
    expect((await read(null, "hold")).status).toBe(401)
    expect((await read(newDocsCall()!.token, "hold")).status).toBe(401)
    await test.db.triageSession.updateMany({ data: { state: "done" } })
    expect((await read(token, "hold")).status).toBe(401)
  })

  it("reads nothing once somebody who isn't trusted has a word in it", async () => {
    const { token, issue } = await started()
    await makeReport(test.db, { issueId: issue.id, text: "Me too" })
    expect((await read(token, "repositories")).status).toBe(409)
  })

  it("names no topic that its issue has nothing for", async () => {
    const org = await makeOrg(test.db, { triageBy: "sessions" })
    const app = await makeApp(test.db, { orgId: org.id })
    const issue = await makeIssue(test.db, { appId: app.id })
    const looked = (await lookAt(test.db, issue.id, new Date()))!
    const told = shortTold(looked, newDocsCall()!)
    for (const topic of ["repositories", "fixer_instructions", "delivery"]) {
      expect(told).not.toContain(`\n- ${topic}: `)
    }
  })

  // Every session reads it. What only some issues need goes into a topic.
  it("starts with short rules of Kaido's own", async () => {
    const { issue } = await setUp()
    const looked = (await lookAt(test.db, issue.id, new Date()))!
    expect(shortTold(looked, newDocsCall()!).length).toBeLessThan(7000)
    expect(triageTask(looked, 9000, newDocsCall())).not.toBeNull()
  })

  it("has every field of the answer", async () => {
    const { issue } = await setUp()
    const looked = (await lookAt(test.db, issue.id, new Date()))!
    const told = shortTold(looked, newDocsCall()!)
    for (const field of [
      "kind (fix",
      "repoId?",
      "delivery?",
      "reads?",
      "question?",
      "reason?",
      "duplicateOf?",
      "reopen?",
      "waitsFor?",
      "waitsForPull?",
      "recommended?",
      "ask?",
      "issueKind",
      "severity?",
      "testable?",
      "reasoning",
      "title",
      "publicSummary",
    ]) {
      expect(told).toContain(`\n- ${field} `.replace("fix ", "fix"))
    }
  })
})
