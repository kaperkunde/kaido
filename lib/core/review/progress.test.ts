import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"

import type { FakeLlm } from "@kaperkunde/ai/testing"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { getIssue, listIssues } from "@/lib/core/actions/review"
import { executeAction } from "@/lib/core/contracts/action"
import { resetEnv } from "@/lib/env"
import { createTestDb, type TestDb } from "@/test/db"
import {
  makeAdmin,
  makeApp,
  makeIssue,
  makeOrg,
  makeReport,
} from "@/test/factories"
import {
  createFakeLlm,
  resetOverrides,
  useFakes,
  useLlmEnv,
} from "@/test/fakes"

import { claimName, reviewProgress } from "./progress"
import { reviewIssue, startReviewRun } from "./run"

const at = (time: string) => new Date(`2026-12-22T${time}:00Z`)

describe("what happens with a new issue", () => {
  let test: TestDb
  let llm: FakeLlm
  let gate: Server
  let restore: () => void
  /** Called while the model is asked. */
  let during: () => Promise<void> = async () => {}
  let failures: unknown[] = []

  beforeAll(async () => {
    useFakes()
    test = await createTestDb()
    llm = await createFakeLlm()
    // Holds each question to the model until `during` is done with it.
    gate = createServer((request, response) => {
      void (async () => {
        const body: Buffer[] = []
        for await (const chunk of request) body.push(chunk as Buffer)
        await during().catch((error: unknown) => failures.push(error))
        const answer = await fetch(
          new URL(request.url!, new URL(llm.baseURL).origin),
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: Buffer.concat(body),
          },
        )
        response.writeHead(answer.status, {
          "content-type": answer.headers.get("content-type") ?? "",
        })
        response.end(Buffer.from(await answer.arrayBuffer()))
      })()
    })
    await new Promise<void>((done) => gate.listen(0, "127.0.0.1", done))
    const { port } = gate.address() as AddressInfo
    restore = useLlmEnv(`http://127.0.0.1:${port}/v1`)
    process.env.KAIDO_SCHEDULER = "on"
    resetEnv()
  })
  afterAll(async () => {
    restore()
    resetOverrides()
    gate.closeAllConnections()
    gate.close()
    await llm.close()
    await test.close()
  })
  beforeEach(() => {
    during = async () => {}
    failures = []
    llm.setScript(() => {
      return {
        calls: [
          {
            name: "submit_verdict",
            args: {
              reasoning: "Because.",
              title: "Sync fails",
              publicSummary: "Sync fails.",
              kind: "hold",
            },
          },
        ],
      }
    })
  })

  async function setup(org: Parameters<typeof makeOrg>[1] = {}, issues = 1) {
    const { id: orgId } = await makeOrg(test.db, org)
    const app = await makeApp(test.db, { orgId })
    const made = []
    for (let i = 0; i < issues; i++) {
      const issue = await makeIssue(test.db, { appId: app.id, reportCount: 1 })
      await makeReport(test.db, { issueId: issue.id })
      made.push(issue)
    }
    return { orgId, appId: app.id, issues: made, issue: made[0]! }
  }

  const progress = async (issueId: string, now = new Date()) => {
    const issue = await test.db.issue.findUniqueOrThrow({
      where: { id: issueId },
    })
    return (await reviewProgress(test.db, issue.orgId, now, [issueId]))(issue)
  }

  it("says when the scheduled run starts, and when that is any moment", async () => {
    const { orgId, issue } = await setup()
    expect(await progress(issue.id, at("20:00"))).toEqual({
      state: "scheduled",
      at: "2026-12-23T02:00:00.000Z",
    })
    expect(await progress(issue.id, at("01:57"))).toMatchObject({
      state: "soon",
    })
    // Due, and the next tick takes it.
    expect(await progress(issue.id, at("02:00"))).toMatchObject({
      state: "soon",
    })
    await test.db.jobRun.create({
      data: {
        name: claimName(orgId),
        runKey: "2026-12-22",
        startedAt: at("02:00"),
        finishedAt: at("02:01"),
      },
    })
    expect(await progress(issue.id, at("02:02"))).toEqual({
      state: "scheduled",
      at: "2026-12-23T02:00:00.000Z",
    })
  })

  it("says when nothing starts it", async () => {
    const { issue } = await setup({ reviewFrequency: "manual" })
    expect(await progress(issue.id)).toMatchObject({ state: "unscheduled" })
    const model = process.env.KAIDO_LLM_MODEL
    process.env.KAIDO_LLM_MODEL = ""
    resetEnv()
    try {
      expect(await progress(issue.id)).toMatchObject({ state: "off" })
    } finally {
      process.env.KAIDO_LLM_MODEL = model
      resetEnv()
    }
  })

  it("is only about new issues with an app", async () => {
    const { appId } = await setup()
    const open = await makeIssue(test.db, { appId, status: "open" })
    const undecided = await makeIssue(test.db, { appId, appUndecided: true })
    expect(await progress(open.id)).toBeNull()
    expect(await progress(undecided.id)).toBeNull()
  })

  it("follows a run through its issues, on both screens", async () => {
    const { orgId, appId, issues } = await setup(
      { reviewFrequency: "manual" },
      2,
    )
    const ctx = {
      db: test.db,
      admin: await makeAdmin(test.db),
      orgId,
      now: new Date(),
    }
    const [first, second] = issues
    const seen: unknown[] = []
    let late: string | null = null
    during = async () => {
      late ??= (await makeIssue(test.db, { appId })).id
      seen.push([
        (await progress(first!.id))?.state,
        (await progress(second!.id))?.state,
        (await progress(late))?.state,
      ])
      const list = await executeAction(listIssues, ctx, {
        search: `#${second!.number}`,
      })
      expect(list).toMatchObject({ issues: [{ review: { state: "running" } }] })
      const one = await executeAction(getIssue, ctx, { number: second!.number })
      expect(one).toMatchObject({ issue: { review: { state: "running" } } })
    }
    const run = await startReviewRun(test.db, { orgId, trigger: "manual" })
    if (!run.ok) throw new Error(run.message)
    expect((await run.done).error).toBeNull()
    expect(failures).toEqual([])
    expect(seen).toEqual([
      ["running", "running", "unscheduled"],
      [undefined, "running", "unscheduled"],
    ])
    expect(await progress(second!.id)).toBeNull()
  })

  it("reviews one issue once at a time", async () => {
    const { issue } = await setup()
    during = async () => {
      expect(await progress(issue.id)).toMatchObject({ state: "running" })
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    const results = await Promise.all([
      reviewIssue(test.db, { issueId: issue.id }),
      reviewIssue(test.db, { issueId: issue.id }),
    ])
    expect(failures).toEqual([])
    expect(results.map((result) => result.ok).sort()).toEqual([false, true])
    expect(results.find((result) => !result.ok)).toMatchObject({
      code: "CONFLICT",
    })
    // Afterwards it can be asked for again.
    expect((await reviewIssue(test.db, { issueId: issue.id })).ok).toBe(true)
  })

  it("does not wait for a review that died", async () => {
    const { orgId, issue } = await setup({ reviewFrequency: "manual" })
    await test.db.reviewRun.create({
      data: {
        orgId,
        trigger: "single",
        pending: [issue.id],
        startedAt: new Date(Date.now() - 11 * 60_000),
      },
    })
    expect(await progress(issue.id)).toMatchObject({ state: "unscheduled" })
    expect((await reviewIssue(test.db, { issueId: issue.id })).ok).toBe(true)
  })
})
