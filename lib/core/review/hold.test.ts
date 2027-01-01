import type { FakeLlm } from "@kaperkunde/ai/testing"
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest"

import { closeIssue, getIssue, setVerdict } from "@/lib/core/actions/review"
import { executeAction } from "@/lib/core/contracts/action"
import { leadsTo } from "@/lib/core/fix/findings"
import { shortRepo } from "@/lib/core/issues/labels"
import { resetEnv } from "@/lib/env"
import type { CloseReason, Issue } from "@/lib/generated/prisma/client"
import { createTestDb, type TestDb } from "@/test/db"
import {
  makeAdmin,
  makeApp,
  makeConnection,
  makeFixRun,
  makeIssue,
  makeOrg,
  makeRepo,
  makeReport,
} from "@/test/factories"
import {
  createFakeLlm,
  resetOverrides,
  useFakes,
  useLlmEnv,
} from "@/test/fakes"

import { MINUTE, pullBench } from "@/test/pulls"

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
  let fakes: ReturnType<typeof useFakes>
  let requests: LlmRequest[]
  let answer: Record<string, unknown>
  let ctx: Parameters<typeof executeAction>[1]
  let orgId: string
  let appId: string

  beforeAll(async () => {
    fakes = useFakes()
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

  const HAND =
    "What: So.\nPart left: yes\nStill open: The tag is missing.\nBy hand: Push it."
  async function mergeOf(issue: Issue, mergeNote: string) {
    const repo = await makeRepo(test.db, { appId })
    await makeFixRun(test.db, {
      issueId: issue.id,
      repoId: repo.id,
      state: "merged",
      finishedAt: new Date(),
      mergeNote,
    })
    // What is decided from now on is later.
    await new Promise((done) => setTimeout(done, 5))
  }

  it("is reviewed once that one is merged and waits for a person's step", async () => {
    const [first, second] = [await file(), await file()]
    await hold(second, first.number)
    await mergeOf(first, HAND)
    expect(await due()).toContain(second.number)
    await pass()
    expect(requests).toHaveLength(1)
    expect(requests[0]!.prompt).toContain(
      `to wait for #${first.number}, which is now merged, with only a step for a person left`,
    )
    // Who waits knowing that needs the step.
    expect((await hold(second, first.number)).ok).toBe(true)
    expect(await due()).not.toContain(second.number)
    await close(first, "fixed")
    expect(await due()).toContain(second.number)
  })

  it("waits on where a part is left for a fixer, or it is open again", async () => {
    const [first, second] = [await file(), await file()]
    await hold(second, first.number)
    await mergeOf(first, "Part left: yes\nStill open: The list is unsorted.")
    expect(await due()).not.toContain(second.number)
    await test.db.fixRun.updateMany({ data: { mergeNote: HAND } })
    expect(await due()).toContain(second.number)
    await test.db.issue.update({
      where: { id: first.id },
      data: { openedAt: new Date() },
    })
    expect(await due()).not.toContain(second.number)
  })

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
    // A person's own hold does not end what it waits for.
    await hold(second)
    expect(await hold(first, third.number)).toMatchObject(no)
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

  describe("on a pull request", () => {
    const LATER = 10 * MINUTE

    /** The app's own repository and another app's, with an open one in each. */
    async function repos() {
      const connectionId = (await makeConnection(test.db, { orgId })).id
      const other = await makeApp(test.db, { orgId })
      const own = await makeRepo(test.db, { appId, connectionId })
      const far = await makeRepo(test.db, { appId: other.id, connectionId })
      const bench = pullBench(
        () => test,
        () => fakes,
      )
      bench.open(own.fullName, 7)
      const pull = bench.open(far.fullName, 7)
      return { own, far, pull }
    }
    const holdFor = (issue: Issue, repo: string, number = 7) =>
      executeAction(setVerdict, ctx, {
        number: issue.number,
        decision: { kind: "hold", waitsForPull: { repo, number } },
      })
    const note = (issueId: string, body: string) =>
      test.db.activityEntry.create({ data: { issueId, type: "note", body } })
    const passLater = async (by: number) => {
      const said = await tick(test.db, new Date(Date.now() + by))
      await reviewsIdle()
      return said
    }

    it.each([
      ["merged", { merged: true, state: "closed" as const }, "merged"],
      ["closed", { state: "closed" as const }, "closed without being merged"],
    ])(
      "is left alone until that one is %s, then reviewed at once",
      async (_how, ends, now) => {
        const { far, pull } = await repos()
        const issue = await file()
        await note(issue.id, `Wait for ${far.fullName} pull request 7.`)
        answer = {
          kind: "hold",
          waitsForPull: { repo: far.fullName, number: 7 },
        }
        await reviewIssue(test.db, { issueId: issue.id })
        expect(requests[0]!.prompt).toContain(
          `- pull request 7 of ${far.fullName}: open`,
        )
        const name = `${shortRepo(far.fullName)} PR 7`
        expect(
          await executeAction(getIssue, ctx, { number: issue.number }),
        ).toMatchObject({
          issue: {
            verdict: { label: `hold until ${name} is merged` },
            state: { state: "waiting", reason: "pull_request" },
          },
        })
        expect(await due()).toEqual([])
        expect(await passLater(LATER)).toBe("idle")

        Object.assign(pull, ends)
        // It is not asked about each minute.
        expect(await passLater(LATER + MINUTE)).toBe("idle")
        answer = { kind: "close", reason: "wont_fix" }
        expect(await passLater(2 * LATER)).toBe("1 started")
        expect(requests).toHaveLength(2)
        expect(requests[1]!.prompt).toContain(
          `to wait for pull request 7 of ${far.fullName}, which is now ${now}`,
        )
      },
    )

    it("waits on while the forge does not answer, and not for one that is gone", async () => {
      const { far } = await repos()
      const issue = await file()
      await holdFor(issue, far.fullName)
      const spy = vi
        .spyOn(fakes.forge, "getPullRequest")
        .mockResolvedValue({ ok: false, code: "UNAVAILABLE", message: "Down." })
      await passLater(LATER)
      expect(spy).toHaveBeenCalledOnce()
      expect(await due()).toEqual([])
      spy.mockRestore()
      fakes.forge.openPulls.delete(`${far.fullName}#7`)
      await passLater(2 * LATER)
      expect(requests).toHaveLength(1)
    })

    it("is free when the repository is", async () => {
      const { far } = await repos()
      const issue = await file()
      await holdFor(issue, far.fullName)
      await test.db.repo.delete({ where: { id: far.id } })
      expect(await due()).toEqual([issue.number])
    })

    it("takes a short name, and refuses what cannot be waited for", async () => {
      const { own, far, pull } = await repos()
      const [issue, other] = [await file(), await file()]
      const no = { ok: false, code: "INVALID" }
      expect(await holdFor(issue, "acme/nothing")).toMatchObject(no)
      expect(await holdFor(issue, far.fullName, 99)).toMatchObject(no)
      expect(
        await executeAction(setVerdict, ctx, {
          number: issue.number,
          decision: {
            kind: "hold",
            waitsFor: other.number,
            waitsForPull: { repo: far.fullName, number: 7 },
          },
        }),
      ).toMatchObject(no)
      await holdFor(issue, shortRepo(far.fullName))
      await holdFor(issue, far.fullName)
      expect(await test.db.verdict.count()).toBe(1)
      expect(await latest(issue.id)).toMatchObject({
        waitsForPull: 7,
        waitsForRepoId: far.id,
      })
      // The same number elsewhere is another one.
      await holdFor(issue, own.fullName)
      expect(await latest(issue.id)).toMatchObject({ waitsForRepoId: own.id })
      pull.merged = true
      expect(await holdFor(other, far.fullName)).toMatchObject(no)
    })

    it("waits for no circle", async () => {
      const { far } = await repos()
      const [first, second] = [await file(), await file()]
      await makeFixRun(test.db, {
        issueId: second.id,
        repoId: far.id,
        state: "merged",
        prNumber: 7,
      })
      const no = { ok: false, code: "INVALID" }
      expect(await holdFor(second, far.fullName)).toMatchObject(no)
      expect((await holdFor(first, far.fullName)).ok).toBe(true)
      expect(await leadsTo(test.db, first.id, second.id)).toBe(true)
      expect(await hold(second, first.number)).toMatchObject(no)
    })

    it("is only held by the reviewer for one it was shown", async () => {
      const { own, far } = await repos()
      const named = await file(`After ${far.fullName}#7 and pull request 7`)
      answer = { kind: "hold", waitsForPull: { repo: far.fullName, number: 7 } }
      // A stranger's report does not open another app.
      await reviewIssue(test.db, { issueId: named.id })
      expect(await latest(named.id)).toMatchObject({ kind: "human_review" })
      expect(requests[0]!.prompt).not.toContain(`of ${far.fullName}: open`)

      const mine = await file("Only after pull request 7")
      answer = { kind: "hold", waitsForPull: { repo: own.fullName, number: 7 } }
      await reviewIssue(test.db, { issueId: mine.id })
      expect(await latest(mine.id)).toMatchObject({
        kind: "hold",
        waitsForRepoId: own.id,
      })
    })

    it("takes a person's yes to a suggested one", async () => {
      const { own } = await repos()
      const issue = await file("Only after pull request 7")
      answer = {
        kind: "human_review",
        recommended: {
          kind: "hold",
          waitsForPull: { repo: own.fullName, number: 7 },
        },
        ask: {
          summary: "Sync fails.",
          question: "Wait for the pull request?",
          recommended: { action: "hold" },
        },
      }
      await reviewIssue(test.db, { issueId: issue.id })
      const { id, name } = ctx.admin
      const by = { userId: id, name }
      expect(
        await approveReview(test.db, { issueId: issue.id, by }),
      ).toMatchObject({ ok: true })
      expect(await latest(issue.id)).toMatchObject({
        kind: "hold",
        waitsForPull: 7,
      })
    })

    it("has a fix that stopped wait, in its own repository only", async () => {
      const { own, far } = await repos()
      const issue = await file()
      const run = await makeFixRun(test.db, {
        issueId: issue.id,
        repoId: own.id,
        state: "paused",
        sessionId: "session",
        abandonReason: "needs_person",
        waitedForPulls: [7, 5],
      })
      await test.db.issue.update({
        where: { id: issue.id },
        data: { fixerSince: new Date(), status: "waiting_review" },
      })
      expect(await holdFor(issue, far.fullName)).toMatchObject({
        ok: false,
        code: "CONFLICT",
      })
      expect(await holdFor(issue, own.fullName)).toMatchObject({ ok: true })
      expect(
        await test.db.fixRun.findUniqueOrThrow({ where: { id: run.id } }),
      ).toMatchObject({
        state: "queued",
        waitingForPull: 7,
        waitedForPulls: [5, 7],
        abandonReason: null,
      })
    })
  })
})
