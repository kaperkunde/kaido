import { afterAll, beforeAll, describe, expect, it } from "vitest"

import type { Ask } from "@/lib/core/contracts/ask"
import { IssueStatus } from "@/lib/generated/prisma/enums"
import { ASK } from "@/test/ask"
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

const makeVerdict = (issueId: string, ask: Ask | null) =>
  test.db.verdict.create({
    data: {
      issueId,
      source: "ai",
      kind: "human_review",
      state: "awaiting_review",
      ...(ask ? { ask } : {}),
    },
  })

describe("what waits for you", () => {
  it.each(["summary", "question", "recommended"] as const)(
    "is never stored without its %s",
    async (field) => {
      const app = await makeApp(test.db)
      const issue = await makeIssue(test.db, { appId: app.id })
      for (const value of [undefined, ""]) {
        await expect(
          makeVerdict(issue.id, { ...ASK, [field]: value }),
        ).rejects.toThrow()
      }
    },
  )

  it("is what Triage lists, and no other status counts", async () => {
    const org = await makeOrg(test.db)
    const app = await makeApp(test.db, { orgId: org.id })
    const waiting: number[] = []
    const soon: number[] = []
    for (const status of Object.values(IssueStatus)) {
      const issue = await makeIssue(test.db, { appId: app.id })
      await test.db.issue.update({ where: { id: issue.id }, data: { status } })
      // One as it may look for a moment: nothing says what is asked.
      await makeVerdict(issue.id, null)
      if (status !== "waiting_review") continue
      soon.push(issue.number)
      const whole = await makeIssue(test.db, { appId: app.id, status })
      await makeVerdict(whole.id, ASK)
      waiting.push(whole.number)
      const noApp = await makeIssue(test.db, {
        appId: app.id,
        status,
        appUndecided: true,
      })
      waiting.push(noApp.number)
    }

    const queue = await reviewQueue(test.db, org.id)
    expect(queue.items.map((item) => item.number)).toEqual(waiting)
    expect(queue.total).toBe(waiting.length)
    // Not counted, and not out of sight either.
    expect(queue.preparing.map((item) => item.number)).toEqual(soon)
    expect(await test.db.issue.count({ where: waitingForYou(org.id) })).toBe(
      waiting.length,
    )
    expect((await listIssueRows(test.db, org.id, {})).waiting).toBe(
      waiting.length,
    )
  })
})
