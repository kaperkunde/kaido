import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { IssueStatus } from "@/lib/generated/prisma/enums"
import { createTestDb, type TestDb } from "@/test/db"
import { makeApp, makeIssue, makeOrg } from "@/test/factories"

import { reviewQueue } from "./overview"
import { listIssueRows } from "./query"
import { waitingForYou } from "./waiting"

/** The number on a badge and the list behind it must agree. */

let test: TestDb

beforeAll(async () => {
  test = await createTestDb()
})
afterAll(() => test.close())

describe("what waits for you", () => {
  it("is what Triage lists, and no other status counts", async () => {
    const org = await makeOrg(test.db)
    const app = await makeApp(test.db, { orgId: org.id })
    const waiting: number[] = []
    for (const status of Object.values(IssueStatus)) {
      const issue = await makeIssue(test.db, { appId: app.id })
      await test.db.issue.update({ where: { id: issue.id }, data: { status } })
      if (status === "waiting_review") waiting.push(issue.number)
    }

    const queue = await reviewQueue(test.db, org.id)
    expect(queue.items.map((item) => item.number)).toEqual(waiting)
    expect(queue.total).toBe(waiting.length)
    expect(await test.db.issue.count({ where: waitingForYou(org.id) })).toBe(
      waiting.length,
    )
    expect((await listIssueRows(test.db, org.id, {})).waiting).toBe(
      waiting.length,
    )
  })
})
