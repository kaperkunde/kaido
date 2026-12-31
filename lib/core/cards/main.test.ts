import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { reopenIssue } from "@/lib/core/issues/manage"
import { listMainBranches } from "@/lib/core/main/list"
import { tick } from "@/lib/core/main/read"
import type { CloseReason } from "@/lib/generated/prisma/enums"
import type { ForgeBranchRun } from "@/lib/core/contracts/forge"
import { createTestDb, type TestDb } from "@/test/db"
import { makeAdmin, makeGithubApp, makeRepo } from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"

import { withMainCards } from "./main"
import type { CardView } from "./types"
import { countSentences, questionProblem, summaryProblem } from "./words"

const at = (minutes: number) =>
  new Date(Date.parse("2026-12-10T12:00:00Z") + minutes * 60_000)

const failed = (
  minute: number,
  extra: Partial<ForgeBranchRun> = {},
): ForgeBranchRun => ({
  key: "workflow:1",
  name: "release",
  workflow: true,
  state: "failed",
  suiteId: `suite-${minute}`,
  sha: "a".repeat(40),
  title: "A change",
  pull: null,
  url: "https://github.test/runs/1",
  startedAt: at(minute),
  finishedAt: at(minute),
  gone: false,
  ...extra,
})

describe("the card of a failure on a main branch", () => {
  let test: TestDb
  let fakes: ReturnType<typeof useFakes>
  let repo: Awaited<ReturnType<typeof makeRepo>>
  let by: { userId: string; name: string }

  beforeAll(async () => {
    test = await createTestDb()
    await makeGithubApp(test.db)
    by = { userId: (await makeAdmin(test.db)).id, name: "Sam" }
  })
  afterAll(() => test.close())
  beforeEach(async () => {
    resetOverrides()
    fakes = useFakes()
    await test.db.repo.deleteMany()
    await test.db.issue.deleteMany()
    repo = await makeRepo(test.db)
    // A person approves each fix, so there is an issue after 10 minutes.
    await test.db.app.updateMany({ data: { alwaysReviewFixes: true } })
  })

  const pass = async (minute: number, ...runs: ForgeBranchRun[]) => {
    fakes.forge.branchRuns.set(`${repo.fullName}:main`, runs)
    await tick(test.db, at(minute))
  }
  const card = async (): Promise<CardView | null> => {
    const { repositories } = await listMainBranches(test.db, repo.orgId)
    const [read] = await withMainCards(test.db, repo.orgId, repositories)
    return read!.checks[0]!.card
  }
  const buttons = ({ answers, actions }: CardView) =>
    [...answers, ...actions].map(({ label }) => label)
  const close = async (closeReason: CloseReason) => {
    const issue = await test.db.issue.findFirstOrThrow()
    return test.db.issue.update({
      where: { id: issue.id },
      data: { status: "closed", closeReason, closedAt: at(11) },
    })
  }

  it("is its issue's, with the run, while that is open", async () => {
    await pass(10, failed(0))
    const shown = (await card())!
    expect(shown).toMatchObject({
      of: "issue",
      state: { state: "needs_you" },
      question: "Fix this?",
    })
    expect(buttons(shown)).toEqual(["Fix", "Close", "Hold", "Open the run"])
  })

  it("waits for the next run once the issue is closed as fixed", async () => {
    await pass(10, failed(0))
    const { number, id } = await close("fixed")
    const shown = (await card())!
    expect(shown).toMatchObject({
      of: "main",
      title: "release failed on main",
      state: {
        state: "waiting",
        reason: "next_run",
        next: "nobody",
        since: at(11).toISOString(),
      },
      link: { label: `#${number}`, href: `/issues/${number}` },
      question: null,
    })
    expect(summaryProblem(shown.summary)).toBeNull()
    expect(buttons(shown)).toEqual(["Open the run", `Reopen #${number}`])

    // Who knows better gets the usual question, in the same issue.
    await reopenIssue(test.db, { issueId: id, by, now: at(12) })
    await pass(13, failed(0))
    expect(await card()).toMatchObject({ of: "issue", question: "Fix this?" })
    expect(await test.db.issue.count()).toBe(1)
  })

  it("is the closed issue's where a person let it be", async () => {
    await pass(10, failed(0))
    await close("wont_fix")
    const shown = (await card())!
    expect(shown).toMatchObject({
      of: "issue",
      state: { state: "done", reason: "wont_fix" },
    })
    expect(buttons(shown)).toEqual(["Reopen"])
  })

  it("says that it may pass by itself before it is an issue", async () => {
    await pass(1, failed(0))
    expect(await card()).toMatchObject({
      of: "main",
      state: { state: "waiting", reason: "may_pass" },
      question: null,
    })
  })

  it("asks for an app where none uses the repository", async () => {
    await test.db.appRepo.deleteMany({ where: { repoId: repo.id } })
    await pass(10, failed(0))
    const shown = (await card())!
    expect(shown.state).toMatchObject({ state: "needs_you", next: "you" })
    expect(questionProblem(shown.question!)).toBeNull()
    expect(countSentences(shown.summary)).toBeLessThan(4)
    expect(shown.answers).toMatchObject([
      { act: { do: "open", url: "/repositories" } },
    ])
  })

  it("has no card once it passes", async () => {
    await pass(10, failed(0))
    await pass(12, failed(11, { state: "passed" }))
    expect(await card()).toBeNull()
  })

  it("links to no address that is not https", async () => {
    await pass(1, failed(0, { url: "javascript:alert(1)" }))
    expect((await card())!.actions).toEqual([])
  })
})
