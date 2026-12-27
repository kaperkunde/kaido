import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest"

import { pushIssueToForge } from "@/lib/core/actions/forge"
import { getIssue, setIssueConfidential } from "@/lib/core/actions/review"
import { executeAction, type ActionCtx } from "@/lib/core/contracts/action"
import { queueFixRun } from "@/lib/core/fix/queue"
import { tick as fixTick } from "@/lib/core/fix/tick"
import { routeIssue } from "@/lib/core/forge/route"
import { tick as forgeTick } from "@/lib/core/forge/tick"
import { ingestReport } from "@/lib/core/intake/ingest"
import { notifyWatchers } from "@/lib/core/notify"
import { sendDue } from "@/lib/core/notify/send"
import { findApp, type PublicApp } from "@/lib/core/portal/apps"
import { previewLink, redeemLink } from "@/lib/core/portal/confirm"
import { mailFollowLink } from "@/lib/core/portal/mails"
import { publicIssue } from "@/lib/core/portal/status"
import { reviewIssue } from "@/lib/core/review/run"
import type { Prisma } from "@/lib/generated/prisma/client"
import { confidentialCopy, confidentialLeft } from "@/lib/strings/trust"
import { createTestDb, type TestDb } from "@/test/db"
import {
  makeAdmin,
  makeApp,
  makeFixRun,
  makeIssue,
  makeRepo,
  makeReport,
  makeReporter,
} from "@/test/factories"
import {
  createFakeLlm,
  resetOverrides,
  useFakes,
  useLlmEnv,
} from "@/test/fakes"

/** From the moment a person says so, an issue that was there stays inside. */

const TEXT = "Any visitor can read every invoice"
const RULE = "The team keeps this issue confidential"

describe("an issue made confidential later", () => {
  let test: TestDb
  let ctx: ActionCtx
  let fakes: ReturnType<typeof useFakes>
  let app: Awaited<ReturnType<typeof makeApp>>
  let repo: Awaited<ReturnType<typeof makeRepo>>
  let portal: PublicApp
  let now: Date

  beforeAll(async () => {
    test = await createTestDb()
  })
  afterAll(async () => {
    resetOverrides()
    await test.close()
  })
  beforeEach(async () => {
    fakes = useFakes()
    now = new Date()
    await test.db.organization.deleteMany()
    await test.db.fixerConnection.deleteMany()
    await test.pg.exec("DELETE FROM queue.jobs")
    app = await makeApp(test.db, {
      pushIssuesToForge: true,
      portalEnabled: true,
      acceptedTrust: ["anonymous", "verified_email"],
    })
    repo = await makeRepo(test.db, { appId: app.id, private: false })
    ctx = {
      db: test.db,
      admin: await makeAdmin(test.db, { name: "Kim" }),
      orgId: app.orgId,
      now,
    }
    const org = await test.db.organization.findUniqueOrThrow({
      where: { id: app.orgId },
    })
    portal = (await findApp(test.db, org.slug, app.slug))!
  })

  async function pass() {
    now = new Date(now.getTime() + 60_000)
    await fixTick(test.db, now)
  }

  async function open(data: Partial<Prisma.IssueUncheckedCreateInput> = {}) {
    const issue = await makeIssue(test.db, {
      appId: app.id,
      status: "open",
      lastReviewedAt: new Date(),
      title: "Invoices are open to all",
      publicSummary: "Invoices can be read by anybody.",
      reportCount: 1,
      ...data,
    })
    await makeReport(test.db, { issueId: issue.id, text: TEXT })
    return issue
  }

  async function set(numbers: number[], confidential = true) {
    const done = await executeAction(setIssueConfidential, ctx, {
      numbers,
      confidential,
    })
    if (!done.ok) throw new Error(done.message)
    return done.issues
  }

  const report = () =>
    ingestReport(test.db, {
      appId: app.id,
      channel: "api",
      text: TEXT,
      reporter: { externalId: "stranger" },
    })

  const shown = (number: number) =>
    publicIssue(test.db, portal, number, { admin: true })

  const statusLines = async (issueId: string) =>
    test.db.activityEntry.findMany({
      where: { issueId, type: "status" },
      orderBy: { createdAt: "asc" },
      select: { authorName: true, body: true },
    })

  async function fixing(issueId: string) {
    const queued = await queueFixRun(test.db, { issueId, repoId: repo.id })
    if (!queued.ok) throw new Error(queued.message)
    const { id } = queued.fixRun
    return () => test.db.fixRun.findUniqueOrThrow({ where: { id } })
  }

  /** What Kaido did on the forge beyond reading its issues. */
  const written = () =>
    fakes.forge.calls
      .map(({ method }) => method)
      .filter((method) => method !== "listIssues")

  const session = (id: string | null) => fakes.fixer.sessions.get(id!)!

  it("does not go to the forge, by itself or when asked", async () => {
    const issue = await open()
    expect(await set([issue.number])).toEqual([
      {
        number: issue.number,
        error: null,
        already: false,
        left: [{ text: confidentialLeft.page, url: null }],
        told: [],
        notYetTold: [],
      },
    ])
    await forgeTick(test.db, new Date())
    expect(
      await executeAction(pushIssueToForge, ctx, { issue: issue.number }),
    ).toMatchObject({ ok: false, code: "CONFLICT" })
    expect(written()).toEqual([])
    expect(await statusLines(issue.id)).toEqual([
      { authorName: "Kim", body: confidentialCopy.made },
    ])
  })

  it("closes its public page, also to a link that was mailed before", async () => {
    const issue = await open()
    expect(await shown(issue.number)).not.toBeNull()
    await mailFollowLink(test.db, portal, issue, "ann@example.org", now)
    const token = new URL(fakes.mail[0]!.cta!.url).searchParams.get("token")!
    expect(await previewLink(test.db, portal, token)).not.toBeNull()

    await set([issue.number])
    expect(await shown(issue.number)).toBeNull()
    expect(await previewLink(test.db, portal, token)).toBeNull()
    expect(await redeemLink(test.db, portal, token)).toMatchObject({
      ok: false,
    })
    expect(await test.db.watcher.count()).toBe(0)
  })

  it("is joined by no report with the same words", async () => {
    const issue = await open()
    await set([issue.number])
    expect(await report()).toMatchObject({ ok: true, outcome: "new" })
    const { reportCount } = await test.db.issue.findUniqueOrThrow({
      where: { id: issue.id },
    })
    expect(reportCount).toBe(1)
  })

  it("is not merged away when it gets its app", async () => {
    await open()
    const held = await open({ appUndecided: true, appRouting: true })
    await set([held.number])
    await routeIssue(test.db, held.id, now)
    const after = await test.db.issue.findUnique({ where: { id: held.id } })
    expect(after).toMatchObject({ appUndecided: false, confidential: true })
  })

  it("is not shown to the reviewer of one it looked like before", async () => {
    const llm = await createFakeLlm()
    const restore = useLlmEnv(llm.baseURL)
    try {
      const sent: string[] = []
      llm.setScript((request) => {
        sent.push(JSON.stringify(request))
        return { text: "No." }
      })
      const issue = await open()
      const other = await makeIssue(test.db, {
        appId: app.id,
        maybeDuplicateOfId: issue.id,
      })
      await makeReport(test.db, { issueId: other.id, text: "Sync is slow" })
      await set([issue.number])
      await reviewIssue(test.db, { issueId: other.id })
      expect(sent.length).toBeGreaterThan(0)
      expect(sent.join()).not.toContain("Invoices are open")
    } finally {
      restore()
      await llm.close()
    }
  })

  it("says what is outside, writes nothing more there and deletes nothing", async () => {
    const issue = await open({
      forgeRepoId: repo.id,
      forgeNumber: 4,
      forgeUrl: "https://forge.example/4",
    })
    const run = await makeFixRun(test.db, {
      issueId: issue.id,
      repoId: repo.id,
      state: "pr_for_human",
      prNumber: 9,
      prUrl: "https://forge.example/pull/9",
      branch: "claude/invoices",
    })
    const watch = async (
      channel: "email" | "forge",
      data: Parameters<typeof makeReporter>[1] = {},
    ) => {
      const reporter = await makeReporter(test.db, { appId: app.id, ...data })
      await test.db.watcher.create({
        data: { issueId: issue.id, reporterId: reporter.id, channel },
      })
    }
    await watch("email", {
      email: "ann@example.org",
      emailVerifiedAt: new Date(),
    })
    const tell = (body: string) =>
      notifyWatchers(test.db, { issueId: issue.id, kind: "fixed", body })
    await tell("We look at it.")
    await sendDue(test.db, new Date())
    await watch("forge")
    // On its way when the issue is made confidential.
    await tell("Found it.")

    const left = [
      {
        text: confidentialLeft.forgeIssue(repo.fullName, 4),
        url: "https://forge.example/4",
      },
      { text: confidentialLeft.pull(repo.fullName, 9), url: run.prUrl },
      { text: confidentialLeft.page, url: null },
      { text: confidentialLeft.emails(1), url: null },
    ]
    expect((await set([issue.number]))[0]).toMatchObject({ left })
    const page = await executeAction(getIssue, ctx, { number: issue.number })
    expect(page).toMatchObject({
      ok: true,
      issue: { confidential: true, confidentialLeft: left },
    })

    await sendDue(test.db, new Date())
    await tell("Fixed.")
    await sendDue(test.db, new Date())
    await forgeTick(test.db, new Date())
    expect(fakes.forge.comments).toEqual([])
    expect(written()).toEqual([])
    // By mail they still hear it, now without a link.
    expect(fakes.mail).toHaveLength(3)
    expect(fakes.mail.at(-1)!.cta).toBeUndefined()

    // Asked again it is not done twice, and still says it.
    expect((await set([issue.number]))[0]).toMatchObject({
      already: true,
      left,
    })
    expect(await statusLines(issue.id)).toHaveLength(1)
  })

  it("takes several at once and answers for each", async () => {
    const one = await open()
    const two = await open({ confidential: true })
    const answers = await set([one.number, 9999, two.number, one.number])
    expect(answers).toMatchObject([
      { number: one.number, error: null, already: false },
      { number: 9999, error: expect.any(String), left: [] },
      { number: two.number, error: null, already: true, left: [] },
    ])
    expect(await test.db.issue.count({ where: { confidential: true } })).toBe(2)

    const many = await executeAction(setIssueConfidential, ctx, {
      numbers: Array.from({ length: 51 }, (_, i) => i + 1),
      confidential: true,
    })
    expect(many).toMatchObject({ ok: false, code: "INVALID" })
  })

  it("gives a run that has not started the neutral words", async () => {
    const issue = await open()
    const read = await fixing(issue.id)
    expect((await set([issue.number]))[0]).toMatchObject({
      told: [],
      notYetTold: [],
    })
    await pass()
    const run = await read()
    expect(run.taskText).toContain(RULE)
    expect(run.taskText).not.toContain("Put the same in the commit message")
    await pass()
    expect(session(run.sessionId).messages).toEqual([])
  })

  it("tells a session at work once, and opens a neutral pull request", async () => {
    const issue = await open()
    const read = await fixing(issue.id)
    await pass()
    const { sessionId, number, taskText } = await read()
    expect(taskText).not.toContain(RULE)

    const [answer] = await set([issue.number])
    expect(answer).toMatchObject({
      told: [number],
      left: expect.arrayContaining([
        { text: confidentialLeft.atWork(number), url: null },
      ]),
    })
    await pass()
    expect(session(sessionId).messages).toEqual([expect.stringContaining(RULE)])

    const branch = "claude/task-one"
    fakes.forge.branches.add(`${repo.fullName}:${branch}`)
    fakes.forge.diffs.set(`${repo.fullName}:${branch}`, {
      files: ["src/a.ts"],
      additions: 1,
      deletions: 1,
    })
    fakes.fixer.set(sessionId!, {
      state: "turn_ended",
      branch,
      lastMessage: {
        text: "KAIDO-NOTE\nCause: invoices were open to all.",
        at: new Date(now.getTime() + 1000).toISOString(),
      },
    })
    await vi.waitFor(async () => {
      await pass()
      expect(fakes.forge.pullRequests).toHaveLength(1)
    })
    expect(JSON.stringify(fakes.forge.pullRequests)).not.toMatch(/invoices/i)
    expect((await read()).mergeNote).toContain("invoices were open")
  })

  it("tells a session later that did not take the message", async () => {
    const issue = await open()
    const read = await fixing(issue.id)
    await pass()
    const { sessionId, number } = await read()
    fakes.fixer.refuseSend = true
    expect((await set([issue.number]))[0]).toMatchObject({
      told: [],
      notYetTold: [number],
    })
    fakes.fixer.refuseSend = false
    await pass()
    await pass()
    expect(session(sessionId).messages).toEqual([expect.stringContaining(RULE)])
  })

  it("can be taken off again", async () => {
    const issue = await open()
    await set([issue.number])
    expect((await set([issue.number], false))[0]).toMatchObject({
      already: false,
      left: [],
    })
    expect(await shown(issue.number)).not.toBeNull()
    await forgeTick(test.db, new Date())
    expect(written()).toEqual(["createIssue"])
    expect(await report()).toMatchObject({ ok: true, outcome: "merged" })
    expect(await statusLines(issue.id)).toEqual(
      expect.arrayContaining([
        { authorName: "Kim", body: confidentialCopy.off },
      ]),
    )
    const page = await executeAction(getIssue, ctx, { number: issue.number })
    expect(page).toMatchObject({
      issue: { confidential: false, confidentialLeft: [] },
    })
  })
})
