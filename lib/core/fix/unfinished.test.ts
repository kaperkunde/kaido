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

it("keeps `status` as it was where a pull request waits for a person", async () => {
  const app = await makeApp(test.db)
  const repo = await makeRepo(test.db, { appId: app.id })
  const admin = await makeAdmin(test.db)
  const with_ = async (...states: FixState[]) => {
    const issue = await makeIssue(test.db, {
      appId: app.id,
      status: "fix_running",
    })
    for (const state of states) {
      await makeFixRun(test.db, { issueId: issue.id, repoId: repo.id, state })
    }
    return issue.number
  }
  const waits = await with_("failed", "pr_for_human")
  const works = await with_("session_running")
  const { slug: organization } = await test.db.organization.findUniqueOrThrow({
    where: { id: app.orgId },
  })
  const call = async <T>(name: string, args: object) =>
    (await mcpCall({ db: test.db, admin }, name, { organization, ...args }))
      .structuredContent as T
  type Row = { number: number; status: string }
  const list = async (args: object) =>
    (await call<{ issues: Row[] }>("list_issues", args)).issues.map(
      ({ number, status }) => [number, status],
    )

  expect((await list({})).sort()).toEqual([
    [waits, "open"],
    [works, "fix_running"],
  ])
  expect(await list({ status: "fix_running" })).toEqual([
    [works, "fix_running"],
  ])
  expect(await list({ status: "open" })).toContainEqual([waits, "open"])
  expect(await call("get_issue", { number: waits })).toMatchObject({
    issue: { status: "open" },
  })
  expect(await call("get_issue", { number: works })).toMatchObject({
    issue: { status: "fix_running" },
  })
  const { csv } = await call<{ csv: string }>("export_issues_csv", {})
  const row = csv.split("\n").find((line) => line.startsWith(`${waits},`))
  expect(row).not.toContain("fix_running")
})
