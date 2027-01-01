import { afterAll, beforeAll, expect, it } from "vitest"

import { createTestDb, type TestDb } from "@/test/db"
import {
  makeAdmin,
  makeApp,
  makeFixRun,
  makeIssue,
  makeRepo,
  makeReport,
} from "@/test/factories"
import { mcpCall } from "@/test/mcp"

let test: TestDb
beforeAll(async () => {
  test = await createTestDb()
})
afterAll(() => test.close())

it("answers for an issue with all there can be, without the fixer's instructions", async () => {
  const { db } = test
  const app = await makeApp(db)
  const repo = await makeRepo(db, {
    appId: app.id,
    private: true,
    strategy: "merge_dev",
    targetBranch: "dev",
    rulesChooseDelivery: true,
    fixerInstructions: "Only for the fixer.",
  })
  const other = await makeIssue(db, { appId: app.id })
  const issue = await makeIssue(db, {
    appId: app.id,
    kind: "bug",
    title: "Export fails",
    publicSummary: "The export fails.",
    status: "waiting_review",
    lastReviewedAt: new Date(),
    maybeDuplicateOfId: other.id,
    forgeRepoId: repo.id,
    forgeUrl: "https://github.com/acme/web/issues/1",
  })
  await makeReport(db, {
    issueId: issue.id,
    mergeKind: "auto_merged",
    similarity: 0.9,
    postedVia: "a-bot",
  })
  const verdict = await db.verdict.create({
    data: {
      issueId: issue.id,
      kind: "human_review",
      state: "awaiting_review",
      source: "ai",
      reasoning: "A person decides.",
      question: "Which one?",
      fixerNote: "Is this meant?",
      fixerNoteStep: "fix",
      recommended: { kind: "fix", repoId: repo.id, delivery: "pr" },
      ask: {
        summary: "The export fails.",
        question: "Fix it?",
        why: "It is a choice.",
        done: "Looked.",
        recommended: { action: "fix", then: "It is fixed." },
        options: [{ action: "comment", answer: "Yes", then: "It goes on." }],
      },
    },
  })
  await makeFixRun(db, {
    issueId: issue.id,
    repoId: repo.id,
    state: "abandoned",
    abandonReason: "needs_person",
    abandonNote: "Is this meant?",
    testResult: "reproduced",
    testBranch: "claude/test",
    testNote: "It fails.",
  })
  await db.activityEntry.createMany({
    data: [
      {
        issueId: issue.id,
        type: "ai_review",
        verdictId: verdict.id,
        body: "",
      },
      {
        issueId: issue.id,
        type: "fixer_comment",
        authorName: "Ada",
        body: "Go on.",
        sentToCount: 1,
      },
    ],
  })

  const caller = { db, admin: await makeAdmin(db) }
  const result = await mcpCall(caller, "get_issue", {
    number: issue.number,
    repos: ["moveRepos", "fixRepos", "readRepos"],
  })
  expect(result.isError, JSON.stringify(result.content)).toBeFalsy()
  expect(result.structuredContent).toMatchObject({
    awaiting: { ask: { question: "Fix it?" } },
    fixRepos: [
      {
        id: repo.id,
        fullName: repo.fullName,
        private: true,
        delivery: { targetBranch: "dev" },
      },
    ],
    moveRepos: [],
    readRepos: [{ fullName: repo.fullName }],
    reproduction: { result: "reproduced" },
  })
  expect(JSON.stringify(result)).not.toContain("Only for the fixer.")
})

it("gives a list of repositories only when it is asked for", async () => {
  const { db } = test
  const app = await makeApp(db)
  await makeRepo(db, { appId: app.id })
  const other = await makeRepo(db, { appId: app.id })
  const { number } = await makeIssue(db, { appId: app.id })
  const caller = { db, admin: await makeAdmin(db) }
  const get = async (args: Record<string, unknown>) => {
    const result = await mcpCall(caller, "get_issue", {
      number,
      organization: (
        await db.organization.findUniqueOrThrow({ where: { id: app.orgId } })
      ).slug,
      ...args,
    })
    expect(result.isError, JSON.stringify(result.content)).toBeFalsy()
    return result.structuredContent as Record<string, unknown>
  }

  const plain = await get({})
  expect(plain).not.toHaveProperty("moveRepos")
  expect(plain).not.toHaveProperty("fixRepos")
  expect(plain).not.toHaveProperty("readRepos")

  const moving = await get({ repos: ["moveRepos"] })
  expect(moving.moveRepos).toContainEqual(
    expect.objectContaining({ id: other.id }),
  )
  expect(moving).not.toHaveProperty("fixRepos")
  expect(moving).not.toHaveProperty("readRepos")
})
