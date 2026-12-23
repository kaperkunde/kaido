import { afterAll, beforeAll, expect, it } from "vitest"

import { FixState } from "@/lib/generated/prisma/enums"
import { createTestDb, type TestDb } from "@/test/db"
import {
  makeAdmin,
  makeApp,
  makeFixRun,
  makeIssue,
  makeRepo,
} from "@/test/factories"
import { mcpCall } from "@/test/mcp"

let test: TestDb
beforeAll(async () => {
  test = await createTestDb()
})
afterAll(() => test.close())

it("lists as unfinished what is under way or waits for a person", async () => {
  const app = await makeApp(test.db)
  const repo = await makeRepo(test.db, { appId: app.id })
  const admin = await makeAdmin(test.db)
  for (const state of Object.values(FixState)) {
    const issue = await makeIssue(test.db, { appId: app.id })
    await makeFixRun(test.db, { issueId: issue.id, repoId: repo.id, state })
  }
  // Asked before sessions were kept: one still waits, one was closed.
  const asked = await Promise.all(
    (["waiting_review", "closed"] as const).map(async (status) => {
      const issue = await makeIssue(test.db, { appId: app.id, status })
      return makeFixRun(test.db, {
        issueId: issue.id,
        repoId: repo.id,
        state: "abandoned",
        abandonReason: "needs_person",
      })
    }),
  )
  const list = async (args: object) => {
    const result = await mcpCall({ db: test.db, admin }, "list_fix_runs", {
      ...args,
    })
    return (
      result.structuredContent as { runs: { id: string; state: FixState }[] }
    ).runs
  }

  expect(await list({})).toHaveLength(Object.values(FixState).length + 2)
  const unfinished = await list({ active: true })
  expect(unfinished.map((run) => run.state).sort()).toEqual(
    [
      "queued",
      "starting",
      "session_running",
      "blocked",
      "branch_pushed",
      "waiting_ci",
      "waiting_outside",
      "pr_open",
      "pr_for_human",
      "paused",
      "abandoned",
    ].sort(),
  )
  expect(unfinished.find((run) => run.state === "abandoned")?.id).toBe(
    asked[0]!.id,
  )
})
