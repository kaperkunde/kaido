import { afterAll, beforeAll, beforeEach, expect, it } from "vitest"

import { cardOfIssue } from "@/lib/core/cards/read"
import { reviewQueue } from "@/lib/core/issues/overview"
import { paths } from "@/lib/core/urls"
import type { Prisma } from "@/lib/generated/prisma/client"
import { FINDING } from "@/lib/strings/findings"
import { REPRODUCE, SETUP } from "@/lib/strings/fix"
import { READS } from "@/lib/strings/reads"
import {
  KEYLESS_APPROVAL,
  UI,
  UNANSWERED,
  UNTRUSTED_APPROVAL,
} from "@/lib/strings/review"
import { TRY_AGAIN } from "@/lib/strings/state"
import { WHY_ISSUE } from "@/lib/strings/why-you"
import { createTestDb, type TestDb } from "@/test/db"
import { makeAdmin, makeApp, makeIssue, makeRepo } from "@/test/factories"
import { mcpCall } from "@/test/mcp"

let test: TestDb
beforeAll(async () => {
  test = await createTestDb()
})
afterAll(() => test.close())
beforeEach(async () => {
  await test.db.organization.deleteMany()
})

const ASK = {
  summary: "The export leaves out large files.",
  question: "Start a fix?",
  recommended: { action: "fix", label: "Start fix" },
  options: [],
}

/** An issue whose suggested fix waits. */
async function waiting(
  reasoning: string,
  {
    always = false,
    reviewed = true,
    ...verdict
  }: Partial<Prisma.VerdictUncheckedCreateInput> & {
    always?: boolean
    reviewed?: boolean
  } = {},
) {
  const app = await makeApp(test.db, { alwaysReviewFixes: always })
  const repo = await makeRepo(test.db, { appId: app.id })
  const issue = await makeIssue(test.db, {
    appId: app.id,
    status: "waiting_review",
  })
  const run = reviewed
    ? await test.db.reviewRun.create({
        data: { orgId: app.orgId, trigger: "arrival" },
      })
    : null
  await test.db.verdict.create({
    data: {
      issueId: issue.id,
      reviewRunId: run?.id,
      source: "ai",
      kind: "human_review",
      state: "awaiting_review",
      recommended: { kind: "fix", repoId: repo.id },
      ask: ASK,
      reasoning,
      ...verdict,
    },
  })
  const whyYou = async () =>
    (await reviewQueue(test.db, app.orgId)).items[0]?.whyYou
  return { app, repo, issue, whyYou }
}

it("says what held a suggestion back", async () => {
  for (const [note, text] of [
    [UNTRUSTED_APPROVAL, WHY_ISSUE.untrusted],
    [KEYLESS_APPROVAL, WHY_ISSUE.keyless],
    [FINDING.approval, WHY_ISSUE.finding],
    [FINDING.elsewhereOff, WHY_ISSUE.aside],
    [READS.approval, WHY_ISSUE.reads],
    [UNANSWERED, WHY_ISSUE.noAnswer],
  ] as const) {
    const { whyYou } = await waiting(`${note} The report is clear.`)
    expect(await whyYou()).toMatchObject({ text })
  }
})

it("names the setting where one has a person asked", async () => {
  const always = await waiting("The report is clear.", { always: true })
  expect(await always.whyYou()).toEqual({
    text: WHY_ISSUE.always,
    setting: { name: UI.always, href: paths.app(always.app.slug, "rules") },
  })
  const only = await waiting(`${REPRODUCE.review} It is clear.`)
  expect(await only.whyYou()).toEqual({
    text: WHY_ISSUE.onlyReproduced,
    setting: {
      name: SETUP.onlyReproduced,
      href: paths.fixSetup(only.repo.id),
    },
  })
})

it("says so when triage did not want to decide, or a fix ended", async () => {
  const triage = await waiting("It could be either.")
  expect(await triage.whyYou()).toEqual({
    text: WHY_ISSUE.triage,
    setting: null,
  })
  for (const detail of ["", "The session stopped."]) {
    const ended = await waiting(TRY_AGAIN.ended(true, detail), {
      reviewed: false,
    })
    expect(await ended.whyYou()).toMatchObject({ text: WHY_ISSUE.ended })
  }
})

it("takes no words of a report for its own", async () => {
  const { whyYou } = await waiting(`The report says: ${UNTRUSTED_APPROVAL}`)
  expect(await whyYou()).toMatchObject({ text: WHY_ISSUE.triage })
})

it("is on the card, and an assistant gets it with a whole address", async () => {
  const { app, issue } = await waiting("Clear.", { always: true })
  const card = await cardOfIssue(test.db, app.orgId, issue.number)
  expect(card).toMatchObject({
    question: ASK.question,
    whyYou: { text: WHY_ISSUE.always },
  })
  const caller = { db: test.db, admin: await makeAdmin(test.db) }
  const whyYou = {
    text: WHY_ISSUE.always,
    setting: { name: UI.always, url: expect.stringMatching(/^https?:\/\//) },
  }
  const one = await mcpCall(caller, "get_issue", { number: issue.number })
  expect(one.structuredContent).toMatchObject({ whyYou })
  const queue = await mcpCall(caller, "list_review_queue")
  expect(queue.structuredContent).toMatchObject({ items: [{ whyYou }] })
})

it("is null for an issue that asks nothing", async () => {
  const app = await makeApp(test.db)
  const issue = await makeIssue(test.db, { appId: app.id })
  const one = await mcpCall(
    { db: test.db, admin: await makeAdmin(test.db) },
    "get_issue",
    { number: issue.number },
  )
  expect(one.structuredContent).toMatchObject({ whyYou: null })
})
