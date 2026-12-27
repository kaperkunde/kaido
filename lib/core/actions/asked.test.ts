import { afterAll, beforeAll, describe, expect, it } from "vitest"

import {
  getIssue,
  listReviewQueue,
  setVerdict,
} from "@/lib/core/actions/review"
import { executeAction, type ActionCtx } from "@/lib/core/contracts/action"
import { ASK } from "@/test/ask"
import { createTestDb, type TestDb } from "@/test/db"
import {
  makeAdmin,
  makeApp,
  makeFixRun,
  makeIssue,
  makeOrg,
  makeRepo,
} from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"

let test: TestDb

beforeAll(async () => {
  test = await createTestDb()
  useFakes()
})
afterAll(async () => {
  resetOverrides()
  await test.close()
})

describe("a question from the fixer, in an app with two repositories", () => {
  it("names the run that asked, and the answer goes back to it", async () => {
    const org = await makeOrg(test.db)
    const app = await makeApp(test.db, { orgId: org.id })
    await makeRepo(test.db, { appId: app.id, fullName: "acme/web" })
    const api = await makeRepo(test.db, {
      appId: app.id,
      fullName: "acme/worker",
      strategy: "merge_dev",
      targetBranch: "dev",
    })
    const issue = await makeIssue(test.db, {
      appId: app.id,
      status: "waiting_review",
    })
    await makeFixRun(test.db, {
      issueId: issue.id,
      repoId: api.id,
      strategy: "pr",
      state: "abandoned",
      abandonReason: "needs_person",
      abandonNote: "Which limit?",
    })
    await test.db.verdict.create({
      data: {
        issueId: issue.id,
        source: "ai",
        kind: "human_review",
        state: "awaiting_review",
        reasoning: "The fixer asks.",
        fixerNote: "Which limit?",
        ask: ASK,
      },
    })
    const ctx: ActionCtx = {
      db: test.db,
      admin: await makeAdmin(test.db),
      orgId: org.id,
      now: new Date(),
    }
    const asked = {
      question: true,
      askedBy: { repoId: api.id, strategy: "pr" },
      // An assistant asks the same as the card.
      ask: ASK,
    }

    const queue = await executeAction(listReviewQueue, ctx, {})
    expect(queue).toMatchObject({ ok: true, items: [asked] })
    const one = await executeAction(getIssue, ctx, { number: issue.number })
    expect(one).toMatchObject({ ok: true, awaiting: asked })

    const answered = await executeAction(setVerdict, ctx, {
      number: issue.number,
      decision: { kind: "fix", repoId: api.id, delivery: "pr" },
      notes: "100 MB",
    })
    // The asking run's pull request, not the repository's merge.
    expect(answered).toMatchObject({
      ok: true,
      status: "fix_running",
      delivery: "pr",
    })
    const next = await test.db.fixRun.findFirstOrThrow({
      where: { issueId: issue.id, state: "queued" },
    })
    expect(next.repoId).toBe(api.id)
  })
})
