import { afterAll, beforeAll, beforeEach, expect, it } from "vitest"

import type { ForgeOpenPullRequest } from "@/lib/core/contracts/forge"
import { listOpenPulls } from "@/lib/core/pulls/list"
import { waitingForYou } from "@/lib/core/issues/waiting"
import { SETUP } from "@/lib/strings/fix"
import { WHY_PULL } from "@/lib/strings/why-you"
import { fixRunViews } from "@/lib/core/state/runs"
import { createTestDb, type TestDb } from "@/test/db"
import {
  makeApp,
  makeFixRun,
  makeGithubApp,
  makeIssue,
  makeRepo,
} from "@/test/factories"

import { cardOfIssue, issueCardsForYou, listPullCards } from "./read"

/** An issue and its pull request are one piece of work, and one card. */

let test: TestDb
beforeAll(async () => {
  test = await createTestDb()
  await makeGithubApp(test.db)
})
afterAll(() => test.close())
beforeEach(async () => {
  await test.db.organization.deleteMany()
})

async function setup(pulls: Partial<ForgeOpenPullRequest>[]) {
  const app = await makeApp(test.db, { name: "Shop" })
  const repo = await makeRepo(test.db, { appId: app.id, fullName: "acme/shop" })
  const now = new Date()
  await test.db.pullRequestSnapshot.create({
    data: {
      repoId: repo.id,
      items: JSON.parse(
        JSON.stringify(
          pulls.map((pull) => ({
            title: "Fix issue 1",
            author: "kaido-test",
            isBot: true,
            draft: false,
            base: "main",
            head: `topic-${pull.number}`,
            ownBranch: true,
            headSha: `head-${pull.number}`,
            headByPerson: false,
            labels: [],
            checks: "passed",
            conflicts: false,
            createdAt: now,
            ...pull,
          })),
        ),
      ),
      readAt: now,
      triedAt: now,
    },
  })
  const issue = await makeIssue(test.db, {
    appId: app.id,
    status: "fix_running",
    title: "Export is empty",
    fixerSince: now,
  })
  const run = await makeFixRun(test.db, {
    issueId: issue.id,
    repoId: repo.id,
    prNumber: 40,
    branch: "topic-40",
    state: "pr_for_human",
    headSha: "head-40",
  })
  return { app, repo, issue, run, orgId: app.orgId }
}

it("asks for the merge on the issue's card, once", async () => {
  const { issue, run, orgId } = await setup([{ number: 40 }])
  const card = await cardOfIssue(test.db, orgId, issue.number)
  expect(card).toMatchObject({
    of: "issue",
    state: { state: "needs_you", owner: "fixer" },
    question: expect.stringMatching(/\?$/),
  })
  expect(card!.answers[0]!.act).toMatchObject({ do: "merge" })
  // Merge, Close and Hold stand there once each.
  const labels = [...card!.answers, ...card!.actions].map(({ label }) => label)
  expect(new Set(labels).size).toBe(labels.length)

  // It waits for you, and is counted so.
  expect(await waitingForYou(test.db, orgId)).toEqual([issue.id])
  expect((await issueCardsForYou(test.db, orgId)).total).toBe(1)
  // Among the pull requests that need you it would be there twice.
  const apart = await listOpenPulls(test.db, orgId, { apart: true })
  expect(apart.needYou).toBe(0)
  const all = await listOpenPulls(test.db, orgId)
  expect(all).toMatchObject({ needYou: 1, items: [{ onIssue: true }] })
  // And its run says what the card says.
  expect((await fixRunViews(test.db, orgId, [run.id])).get(run.id)).toEqual({
    state: card!.state,
    onCard: true,
  })
})

it("says beside the question why Kaido does not merge it", async () => {
  const { issue, repo, orgId } = await setup([{ number: 40 }])
  await test.db.repo.update({
    where: { id: repo.id },
    data: { strategy: "pr" },
  })
  const card = await cardOfIssue(test.db, orgId, issue.number)
  expect(card!.whyYou).toMatchObject({
    text: WHY_PULL.repo,
    setting: { name: SETUP.strategy },
  })
})

it("has a question and an answer when the pull request needs a fix first", async () => {
  const { issue, orgId } = await setup([{ number: 40, checks: "failed" }])
  const card = await cardOfIssue(test.db, orgId, issue.number)
  expect(card!.state.state).toBe("needs_you")
  expect(card!.question).toBe("Send it back to the fixer?")
  expect(card!.answers[0]).toMatchObject({ kind: "answer", label: "Fix" })
})

it("gives a bot's pull request to the fixer, which nobody has to triage", async () => {
  const { orgId } = await setup([
    { number: 50, author: "other[bot]", checks: "failed" },
  ])
  const { cards } = await listPullCards(test.db, orgId, {})
  const [card] = cards
  expect(card!.state).toMatchObject({
    state: "needs_you",
    title: "Fixer needs you",
  })
  const labels = [...card!.answers, ...card!.actions].map(({ label }) => label)
  expect(labels).toContain("Fix")
  expect(labels).not.toContain("Triage")
})

it("says how a run ended, and not what its issue is at since", async () => {
  const { issue, repo, orgId } = await setup([{ number: 40 }])
  const old = await makeFixRun(test.db, {
    issueId: issue.id,
    repoId: repo.id,
    state: "failed",
    createdAt: new Date(0),
    finishedAt: new Date(0),
  })
  expect(
    (await fixRunViews(test.db, orgId, [old.id])).get(old.id),
  ).toMatchObject({ state: { state: "done", reason: "failed" }, onCard: false })
})
