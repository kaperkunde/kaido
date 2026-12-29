import type { FakeLlm } from "@kaperkunde/ai/testing"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { closeIssue, getIssue, setVerdict } from "@/lib/core/actions/review"
import { executeAction } from "@/lib/core/contracts/action"
import { leadsTo } from "@/lib/core/fix/findings"
import { resetEnv } from "@/lib/env"
import type { CloseReason, Issue } from "@/lib/generated/prisma/client"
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

import { approveReview } from "./execute"
import { reviewIssue, reviewsIdle } from "./run"
import { issuesToReview } from "./select"
import { tick } from "./tick"

type LlmRequest = Parameters<
  Extract<Parameters<FakeLlm["setScript"]>[0], (...args: never[]) => unknown>
>[0]

describe("an issue that depends on another", () => {
  let test: TestDb
  let llm: FakeLlm
  let restore: () => void
  let requests: LlmRequest[]
  let answer: Record<string, unknown>
  let ctx: Parameters<typeof executeAction>[1]
  let orgId: string
  let appId: string

  beforeAll(async () => {
    useFakes()
    test = await createTestDb()
    llm = await createFakeLlm()
    restore = useLlmEnv(llm.baseURL)
    process.env.KAIDO_SCHEDULER = "on"
    resetEnv()
  })
  afterAll(async () => {
    restore()
    resetOverrides()
    await llm.close()
    await test.close()
  })
  beforeEach(async () => {
    await test.db.organization.deleteMany()
    requests = []
    answer = { kind: "hold" }
    llm.setScript((request) => {
      requests.push(request)
      return {
        calls: [
          {
            name: "submit_verdict",
            args: {
              reasoning: "Because.",
              title: "Sync fails",
              publicSummary: "Sync fails.",
              ...answer,
            },
          },
        ],
      }
    })
    // Nothing is reviewed by a schedule or on arrival.
    orgId = (
      await makeOrg(test.db, {
        reviewFrequency: "manual",
        reviewOnArrival: false,
      })
    ).id
    appId = (await makeApp(test.db, { orgId })).id
    ctx = {
      db: test.db,
      admin: await makeAdmin(test.db),
      orgId,
      // After the reports, or those would be news.
      get now() {
        return new Date()
      },
    }
  })

  async function file(text = "Sync is broken", app = appId) {
    const issue = await makeIssue(test.db, { appId: app, reportCount: 1 })
    await makeReport(test.db, { issueId: issue.id, text })
    return issue
  }
  const hold = (issue: Issue, waitsFor?: number) =>
    executeAction(setVerdict, ctx, {
      number: issue.number,
      decision: { kind: "hold", waitsFor },
    })
  const close = (issue: Issue, reason: "fixed" | "wont_fix") =>
    executeAction(closeIssue, ctx, { number: issue.number, reason })
  const pass = async () => {
    const said = await tick(test.db, new Date())
    await reviewsIdle()
    return said
  }
  const due = async () =>
    (await issuesToReview(test.db, orgId)).map((issue) => issue.number)
  const latest = (issueId: string) =>
    test.db.verdict.findFirstOrThrow({
      where: { issueId },
      orderBy: { createdAt: "desc" },
    })

  it.each(["fixed", "wont_fix"] as const)(
    "is left alone until that one is closed (%s), then reviewed at once",
    async (reason) => {
      const first = await file()
      const second = await file()
      answer = { kind: "hold", waitsFor: first.number }
      expect((await reviewIssue(test.db, { issueId: second.id })).ok).toBe(true)
      expect(await latest(second.id)).toMatchObject({
        kind: "hold",
        waitsForId: first.id,
      })
      expect(
        await executeAction(getIssue, ctx, { number: second.number }),
      ).toMatchObject({
        issue: { verdict: { label: `hold until #${first.number} is solved` } },
      })
      expect(await due()).toEqual([first.number])
      expect(await pass()).toBe("idle")
      expect(requests).toHaveLength(1)

      await close(first, reason)
      expect(await due()).toEqual([second.number])
      answer = { kind: "hold" }
      expect(await pass()).toBe("1 started")
      expect(requests).toHaveLength(2)
      expect(requests[1]!.prompt).toContain(
        `to wait for #${first.number}, which is now ${reason === "fixed" ? "solved" : "closed without a change"}`,
      )
      // Once: a hold without a number waits for the schedule again.
      expect(await pass()).toBe("idle")
      expect(requests).toHaveLength(2)
    },
  )

  it("leaves new issues to the schedule when it frees one", async () => {
    const first = await file()
    const second = await file()
    await hold(second, first.number)
    await close(first, "fixed")
    const fresh = await file()
    await pass()
    expect(requests).toHaveLength(1)
    expect(
      await test.db.issue.findUniqueOrThrow({ where: { id: fresh.id } }),
    ).toMatchObject({ status: "new" })
  })

  it("follows a duplicate, and is free when that is itself", async () => {
    const [first, second, third] = [await file(), await file(), await file()]
    await hold(third, first.number)
    await executeAction(setVerdict, ctx, {
      number: first.number,
      decision: { kind: "duplicate", duplicateOf: second.number },
    })
    expect(await due()).toEqual([second.number])
    await executeAction(setVerdict, ctx, {
      number: second.number,
      decision: { kind: "duplicate", duplicateOf: third.number },
    })
    expect(await due()).toEqual([third.number])
  })

  it("is looked at before when there is news", async () => {
    const [first, second] = [await file(), await file()]
    await hold(second, first.number)
    await makeReport(test.db, {
      issueId: second.id,
      text: "It is something else",
      createdAt: new Date(Date.now() + 1000),
    })
    expect(await due()).toEqual([first.number, second.number])
  })

  it("waits for no circle, nothing solved and nothing unknown", async () => {
    const [first, second, third] = [await file(), await file(), await file()]
    const no = { ok: false, code: "INVALID" }
    expect(await hold(first, first.number)).toMatchObject(no)
    expect(await hold(first, 999)).toMatchObject(no)
    await hold(second, first.number)
    await hold(third, second.number)
    expect(await leadsTo(test.db, third.id, first.id)).toBe(true)
    expect(await hold(first, third.number)).toMatchObject(no)
    // One that no longer waits is no part of a circle.
    await hold(second)
    expect(await hold(first, third.number)).toMatchObject({ ok: true })
    await close(second, "fixed")
    expect(await hold(first, second.number)).toMatchObject(no)
  })

  it("can be changed by a person to wait for another or none", async () => {
    const [first, second, third] = [await file(), await file(), await file()]
    await hold(third, first.number)
    await hold(third, first.number)
    expect(await test.db.verdict.count()).toBe(1)
    await hold(third, second.number)
    expect(await latest(third.id)).toMatchObject({ waitsForId: second.id })
    await hold(third)
    expect(await latest(third.id)).toMatchObject({ waitsForId: null })
  })

  it("is only held by the reviewer for an issue it was shown", async () => {
    const other = await makeApp(test.db, { orgId })
    const far = await file("Private words of the other app", other.id)
    const mine = await file(`Needs #${far.number}`)
    answer = { kind: "hold", waitsFor: far.number }
    // A stranger's report does not open another app.
    await reviewIssue(test.db, { issueId: mine.id })
    expect(await latest(mine.id)).toMatchObject({ kind: "human_review" })

    await test.db.activityEntry.create({
      data: {
        issueId: mine.id,
        type: "note",
        body: `Only after #${far.number}.`,
      },
    })
    await reviewIssue(test.db, { issueId: mine.id })
    expect(await latest(mine.id)).toMatchObject({
      kind: "hold",
      waitsForId: far.id,
    })
    const { prompt } = requests.at(-1)!
    expect(prompt).toContain(`#${far.number}: new, of another app`)
    expect(prompt).not.toContain("Private words")
  })

  it("is not told the number of a confidential one", async () => {
    const [first, second] = [await file(), await file()]
    await test.db.issue.update({
      where: { id: first.id },
      data: { confidential: true },
    })
    await hold(second, first.number)
    await reviewIssue(test.db, { issueId: second.id })
    const { prompt } = requests[0]!
    expect(prompt).toContain("to wait for another issue, which is now still")
    expect(prompt).not.toContain(`#${first.number}`)
  })

  it.each([null, "fixed" as CloseReason])(
    "takes a person's yes to a suggested wait (closed: %s)",
    async (closeReason) => {
      const [first, second] = [await file(), await file()]
      answer = {
        kind: "human_review",
        recommended: { kind: "hold", waitsFor: first.number },
        ask: {
          summary: "Sync fails.",
          question: "Wait for the other one?",
          recommended: { action: "hold" },
        },
      }
      await reviewIssue(test.db, { issueId: second.id })
      if (closeReason) await close(first, "fixed")
      const { id, name } = ctx.admin
      expect(
        await approveReview(test.db, {
          issueId: second.id,
          by: { userId: id, name },
        }),
      ).toMatchObject({ ok: true })
      expect(await latest(second.id)).toMatchObject({
        kind: "hold",
        waitsForId: closeReason ? null : first.id,
      })
    },
  )
})
