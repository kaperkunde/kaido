import { afterAll, beforeAll, expect, it } from "vitest"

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

const at = (hour: number) => new Date(Date.UTC(2026, 0, 1, hour))
const url = (name: string) => `https://fixer.example/${name}`

it("gives the session that worked on an issue last", async () => {
  const { db } = test
  const admin = await makeAdmin(db)
  const app = await makeApp(db)
  const repo = await makeRepo(db, { appId: app.id })
  const issue = await makeIssue(db, { appId: app.id })
  const shown = async () => {
    const result = await mcpCall({ db, admin }, "get_issue", {
      number: issue.number,
    })
    const { issue: got } = result.structuredContent as {
      issue: { sessionUrl: string | null }
    }
    return got.sessionUrl
  }
  expect(await shown()).toBeNull()

  await makeFixRun(db, {
    issueId: issue.id,
    repoId: repo.id,
    state: "failed",
    sessionUrl: url("first"),
    startedAt: at(1),
  })
  // Its provider has no page for it.
  await makeFixRun(db, {
    issueId: issue.id,
    repoId: repo.id,
    state: "failed",
    startedAt: at(2),
  })
  expect(await shown()).toBe(url("first"))

  await makeFixRun(db, {
    issueId: issue.id,
    repoId: repo.id,
    state: "pr_open",
    prNumber: 8,
    sessionUrl: url("second"),
    startedAt: at(3),
  })
  expect(await shown()).toBe(url("second"))

  const onPull = (prNumber: number, name: string, hour: number) =>
    db.pullRun.create({
      data: {
        orgId: app.orgId,
        repoId: repo.id,
        prNumber,
        title: "Change",
        headRef: "kaido/fix-1",
        baseRef: "main",
        trigger: "button",
        startSha: "a",
        headSha: "a",
        sessionUrl: url(name),
        startedAt: at(hour),
      },
    })
  await onPull(9, "another", 5)
  expect(await shown()).toBe(url("second"))
  await onPull(8, "pull", 4)
  expect(await shown()).toBe(url("pull"))
})
