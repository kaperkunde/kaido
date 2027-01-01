import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import {
  fileFixerFinding,
  getFixRun,
  getKaidoProblemApp,
  setKaidoProblemApp,
  startWaiting,
} from "@/lib/core/actions/fix"
import { getPullRun } from "@/lib/core/actions/pulls"
import {
  getIssue,
  refileFixerIssue,
  setFixFindings,
} from "@/lib/core/actions/review"
import { executeAction, type ActionCtx } from "@/lib/core/contracts/action"
import { ingestReport } from "@/lib/core/intake/ingest"
import { waitingForYou } from "@/lib/core/issues/waiting"
import { overrides } from "@/lib/core/overrides"
import { requestMerge } from "@/lib/core/pulls/merge"
import { applyDecision, approveReview } from "@/lib/core/review/execute"
import type { Prisma } from "@/lib/generated/prisma/client"
import { FINDING } from "@/lib/strings/findings"
import { WAIT } from "@/lib/strings/fix"
import { ASK, withAsk } from "@/test/ask"
import { createTestDb, type TestDb } from "@/test/db"
import {
  makeOrg,
  makeAdmin,
  makeApp,
  makeFixRun,
  makeIssue,
  makeRepo,
  makeReport,
} from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"
import { ciCheck, pullBench } from "@/test/pulls"

import {
  FINDINGS_MAX,
  FIXER_REPORTER,
  keepFindings,
  readFindings,
} from "./findings"
import { trustedReports } from "@/lib/core/trust/evaluate"
import { findingNeedsPerson } from "./origin"
import { queueFixRun } from "./queue"
import { timelineOf } from "./store"
import { tick } from "./tick"

/** What a session tells of that stood in its way. */

const told = (title: string, { about = "app", wait = false } = {}) =>
  [
    `KAIDO-ISSUE: ${about}`,
    `Title: ${title}`,
    "Tried: running the export.",
    "Stopped by: there is no such tool here.",
    "Instead: read the code.",
    "Would help: install it.",
    ...(wait ? ["Wait: yes"] : []),
  ].join("\n")
const ASKS = withAsk("KAIDO-ABANDON: needs_person\nI cannot run the export.")

describe("reading a message", () => {
  it("takes the blocks off the end and leaves the rest", () => {
    const { text, told: found } = readFindings(
      `${ASKS}\n\n${told("No tool", { wait: true })}\n\n${told("Kaido is slow", { about: "kaido" })}`,
    )
    expect(text).toBe(ASKS)
    expect(found).toMatchObject([
      { target: "app", title: "No tool", wait: true },
      { target: "kaido", title: "Kaido is slow", wait: false },
    ])
    expect(found[0]!.body).toBe(
      "Tried: running the export.\nStopped by: there is no such tool here.\nInstead: read the code.\nWould help: install it.",
    )
  })

  it("takes nothing from other words or half a block", () => {
    expect(readFindings(undefined).told).toEqual([])
    for (const text of [
      "I would write KAIDO-ISSUE: app here.",
      "KAIDO-ISSUE: elsewhere\nTitle: A\nTried: b",
      "KAIDO-ISSUE: app\nTried: without a title",
      "KAIDO-ISSUE: app\nTitle: Without a word more",
      "KAIDO-ISSUE: app\nTitle: ...\nTried: b",
    ]) {
      expect(readFindings(text).told).toEqual([])
    }
  })

  it("takes out secrets and addresses", () => {
    const [one] = readFindings(
      "KAIDO-ISSUE: app\nTitle: Mail to kim@example.org fails\nTried: https://ci.example/a?b=1 at 10.0.0.7 with token=abc123",
    ).told
    expect(one).toMatchObject({
      title: "Mail to [email] fails",
      body: "Tried: [link] at [address] with token=[redacted]",
    })
  })
})

describe("a run", () => {
  let test: TestDb
  let fakes: ReturnType<typeof useFakes>
  let now: Date
  let admin: ActionCtx["admin"]
  const bench = pullBench(
    () => test,
    () => fakes,
  )

  beforeAll(async () => {
    test = await createTestDb()
    admin = await makeAdmin(test.db)
  })
  afterAll(() => test.close())
  beforeEach(async () => {
    resetOverrides()
    fakes = useFakes()
    bench.reset()
    now = new Date(Date.now() - 60 * 24 * 60 * 60_000)
    await test.db.installSettings.deleteMany()
    await test.db.organization.deleteMany()
    await test.db.fixerConnection.deleteMany()
    await test.pg.exec("DELETE FROM queue.jobs")
  })

  async function pass(minutes = 1) {
    now = new Date(now.getTime() + minutes * 60_000)
    await tick(test.db, now)
  }

  type At = Awaited<ReturnType<typeof setUp>>

  async function setUp(
    repoData: Partial<Prisma.RepoUncheckedCreateInput> = {},
    appData: Partial<Prisma.AppUncheckedCreateInput> = {},
  ) {
    const app = await makeApp(test.db, {
      // An app's keyed report starts a fix here.
      orgId: (await makeOrg(test.db, { askUntrusted: false })).id,
      ...appData,
    })
    const repo = await makeRepo(test.db, {
      appId: app.id,
      private: true,
      ...repoData,
    })
    return { app, repo, orgId: app.orgId }
  }

  async function fix(at: At, issueId?: string) {
    const issue = issueId
      ? await test.db.issue.findUniqueOrThrow({ where: { id: issueId } })
      : await makeIssue(test.db, { appId: at.app.id, status: "fix_running" })
    if (!issueId) await makeReport(test.db, { issueId: issue.id })
    const queued = await queueFixRun(test.db, {
      issueId: issue.id,
      repoId: at.repo.id,
    })
    if (!queued.ok) throw new Error(queued.message)
    await pass()
    return { issue, id: queued.fixRun.id }
  }

  const read = (id: string) =>
    test.db.fixRun.findUniqueOrThrow({ where: { id } })
  const events = async (id: string) =>
    timelineOf(await read(id)).map((entry) => entry.event)
  const findings = (fixRunId?: string) =>
    test.db.fixerFinding.findMany({
      where: { fixRunId },
      include: { issue: { include: { reports: true, activity: true } } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    })
  const ctx = (orgId: string): ActionCtx => ({ db: test.db, admin, orgId, now })

  async function say(id: string, text: string, branch?: string) {
    now = new Date(now.getTime() + 1000)
    fakes.fixer.set((await read(id)).sessionId!, {
      state: "turn_ended",
      branch,
      lastMessage: { text, at: now.toISOString() },
    })
    await pass()
  }

  const close = (id: string, closeReason: "fixed" | "wont_fix" = "fixed") =>
    test.db.issue.update({
      where: { id },
      data: { status: "closed", closeReason, closedAt: now },
    })

  async function kaido(orgId?: string) {
    const app = await makeApp(test.db, orgId ? { orgId } : {})
    const set = await executeAction(
      setKaidoProblemApp,
      ctx(orgId ?? app.orgId),
      {
        appId: app.id,
      },
    )
    expect(set.ok).toBe(true)
    return app
  }

  describe("files an issue", () => {
    it("that nobody trusts, with links both ways, and delivers its work", async () => {
      const at = await setUp()
      const run = await fix(at)
      expect(
        fakes.fixer.sessions.get((await read(run.id)).sessionId!)!.run.task,
      ).toContain("KAIDO-ISSUE: <kaido, owner/name, or app for anything else>")
      const key = `${at.repo.fullName}:claude/a`
      fakes.forge.branches.add(key)
      fakes.forge.diffs.set(key, {
        files: ["src/a.ts"],
        additions: 1,
        deletions: 0,
      })
      await say(run.id, `KAIDO-NOTE\nChecked: a test.\n${told("No tool")}`)
      await say(
        run.id,
        `KAIDO-NOTE\nChecked: a test.\n${told("No tool")}`,
        "claude/a",
      )
      await pass()
      expect((await read(run.id)).state).toBe("pr_open")
      const [one, ...more] = await findings(run.id)
      expect(more).toEqual([])
      expect(one!.issue).toMatchObject({
        appId: at.app.id,
        reports: [{ channel: "fixer", trust: "anonymous" }],
      })
      expect(one!.issue!.activity.map((entry) => entry.body)).toContain(
        FINDING.created(FINDING.fixRun((await read(run.id)).number)),
      )
      // The note has nothing of it.
      expect(JSON.stringify((await read(run.id)).mergeNote)).not.toContain(
        "KAIDO-ISSUE",
      )
      const shown = await executeAction(getFixRun, ctx(at.orgId), {
        runId: run.id,
      })
      expect(shown).toMatchObject({
        ok: true,
        run: {
          findings: [
            {
              title: "No tool",
              held: null,
              issue: { number: one!.issue!.number },
            },
          ],
        },
      })
      const filed = await executeAction(getIssue, ctx(at.orgId), {
        number: one!.issue!.number,
      })
      expect(filed).toMatchObject({
        ok: true,
        filedByFixer: [{ run: { id: run.id, issueNumber: run.issue.number } }],
        fixerFindings: [],
      })
      const origin = await executeAction(getIssue, ctx(at.orgId), {
        number: run.issue.number,
      })
      expect(origin).toMatchObject({
        ok: true,
        filedByFixer: [],
        fixerFindings: [{ issue: { number: one!.issue!.number } }],
      })
    })

    it("that carries a trusted request where its fix needs it or an admin filed it", async () => {
      const at = await setUp()
      const issue = await makeIssue(test.db, { appId: at.app.id })
      const mine = { channel: "admin", adminId: admin.id } as const
      await makeReport(test.db, { ...mine, issueId: issue.id })
      const run = await fix(at, issue.id)
      const needs = told("No tool", { wait: true })
      await say(run.id, `${ASKS}\n${told("Slow page")}\n${needs}`)
      const filed = await findings(run.id)
      const slow = filed.find(({ title }) => title === "Slow page")!
      const tool = filed.find(({ title }) => title === "No tool")!
      const why = (issueId: string | null) =>
        findingNeedsPerson(test.db, issueId!, at.repo.id)
      expect(await why(tool.issueId)).toBeNull()
      // Only met on the way: that is more than was asked for.
      expect(await why(slow.issueId)).toBe(FINDING.approval)

      await test.db.fixerFinding.update({
        where: { id: slow.id },
        data: { issueId: null, held: "chain" },
      })
      await test.db.issue.delete({ where: { id: slow.issueId! } })
      const byHand = await executeAction(fileFixerFinding, ctx(at.orgId), {
        findingId: slow.id,
      })
      expect(byHand.ok).toBe(true)
      const again = (await findings(run.id)).find(({ id }) => id === slow.id)!
      expect(await why(again.issueId)).toBeNull()
      // It is not the admin's own report for that.
      expect(await trustedReports(test.db, again.issue!)).toEqual([])
    })

    it("adds the same problem to the issue while that is open", async () => {
      const at = await setUp({ parallelFixes: 3 })
      const a = await fix(at)
      const b = await fix(at)
      await say(a.id, `${ASKS}\n${told("No tool!")}`)
      await say(b.id, `${ASKS}\n${told("no TOOL")}`)
      const [one, two] = await findings()
      expect(two!.issueId).toBe(one!.issueId)
      expect(two!.issue!.reports).toHaveLength(2)
      await close(one!.issueId!)
      const c = await fix(at)
      await say(c.id, `${ASKS}\n${told("No tool")}`)
      const [three] = await findings(c.id)
      expect(three!.issueId).not.toBe(one!.issueId)
      expect(three!.issueId).not.toBeNull()
    })

    it("takes a few for each run", async () => {
      const at = await setUp()
      const run = await fix(at)
      await say(
        run.id,
        [ASKS, ...["Alpha", "Beta", "Gamma", "Delta"].map((t) => told(t))].join(
          "\n",
        ),
      )
      expect(await findings(run.id)).toHaveLength(FINDINGS_MAX)
      expect((await read(run.id)).state).toBe("paused")
    })

    it("leaves a fix for it to a person", async () => {
      const at = await setUp()
      const run = await fix(at)
      await say(run.id, `${ASKS}\n${told("No tool")}`)
      const [one] = await findings(run.id)
      const applied = await applyDecision(test.db, {
        issueId: one!.issueId!,
        source: "ai",
        decision: { kind: "fix", repoId: at.repo.id, reasoning: "Clear." },
      } as Parameters<typeof applyDecision>[1])
      expect(applied.ok).toBe(true)
      expect(
        await test.db.issue.findUniqueOrThrow({
          where: { id: one!.issueId! },
          include: { fixRuns: true },
        }),
      ).toMatchObject({ status: "waiting_review", fixRuns: [] })
    })

    it.each([
      ["starts a fix for it", {}, false, "fix_running"],
      [
        "asks first where the app does",
        { always: true },
        false,
        "waiting_review",
      ],
      ["asks first for a report from nobody known", {}, true, "waiting_review"],
      [
        "asks first where the reviewer does",
        { held: true },
        false,
        "waiting_review",
      ],
    ])(
      "%s, once the organization lets it",
      async (
        _,
        { always = false, held = false }: { always?: boolean; held?: boolean },
        keyless,
        status,
      ) => {
        const at = await setUp({}, { alwaysReviewFixes: always })
        const run = await fix(at)
        await say(run.id, `${ASKS}\n${told("No tool")}`)
        const [one] = await findings(run.id)
        const issueId = one!.issueId!
        if (keyless) await makeReport(test.db, { issueId, keyless: true })
        const set = await executeAction(setFixFindings, ctx(at.orgId), {
          enabled: true,
        })
        expect(set.ok).toBe(true)
        const fixIt = { kind: "fix" as const, repoId: at.repo.id }
        const applied = await applyDecision(test.db, {
          issueId,
          source: "ai",
          decision: held
            ? { kind: "human_review", recommended: fixIt, reasoning: "Unsure." }
            : { ...fixIt, reasoning: "Clear." },
        })
        expect(applied.ok).toBe(true)
        const issue = await test.db.issue.findUniqueOrThrow({
          where: { id: issueId },
          include: {
            fixRuns: true,
            verdicts: true,
            reports: { where: { channel: "fixer" } },
          },
        })
        expect(issue.status).toBe(status)
        expect(issue.fixRuns).toHaveLength(status === "fix_running" ? 1 : 0)
        // It starts, but nobody trusts it more.
        expect(issue.verdicts).toMatchObject([{ trustedName: null }])
        expect(issue.reports).toMatchObject([{ trust: "anonymous" }])
      },
    )

    describe("where the organization lets it start", () => {
      type Data = Partial<Prisma.ReportUncheckedCreateInput>
      const STRANGER: Data = { channel: "portal", trust: "anonymous" }
      const KEYLESS: Data = { ...STRANGER, keyless: true }
      const KEYED: Data = { channel: "api", trust: "unverified_email" }

      async function open(appData: Parameters<typeof setUp>[1] = {}) {
        const at = await setUp({}, appData)
        await test.db.organization.update({
          where: { id: at.orgId },
          data: { fixFindings: true },
        })
        return at
      }

      async function reported(at: At, ...reports: Data[]) {
        const issue = await makeIssue(test.db, { appId: at.app.id })
        for (const data of reports) {
          await makeReport(test.db, { ...data, issueId: issue.id })
        }
        return issue.id
      }

      const decide = async (at: At, issueId: string, by?: "person") => {
        const applied = await applyDecision(test.db, {
          issueId,
          source: by ? "human" : "ai",
          ...(by ? { by: { userId: admin.id, name: admin.name } } : {}),
          decision: { kind: "fix", repoId: at.repo.id, reasoning: "Clear." },
        })
        expect(applied.ok).toBe(true)
        const issue = await test.db.issue.findUniqueOrThrow({
          where: { id: issueId },
          include: {
            fixRuns: { orderBy: { createdAt: "desc" } },
            verdicts: { orderBy: { createdAt: "desc" } },
          },
        })
        return {
          status: issue.status,
          run: issue.fixRuns[0],
          reasoning: issue.verdicts[0]!.reasoning,
        }
      }

      /** What the fixer files while it works on the issue. */
      async function filedOn(at: At, issueId: string, by?: "person") {
        const { run } = await decide(at, issueId, by)
        await pass()
        await say(run!.id, `${ASKS}\n${told("No tool")}`)
        const [one] = await findings(run!.id)
        return one!
      }

      async function starts(at: At, issueId: string) {
        const { status, run, reasoning } = await decide(at, issueId)
        expect(Boolean(run)).toBe(status === "fix_running")
        if (!run) {
          expect(status).toBe("waiting_review")
          expect(reasoning).toBe(`${FINDING.origin} Clear.`)
        }
        return Boolean(run)
      }

      it.each<[string, Data[], boolean]>([
        ["an app's own report", [KEYED], true],
        ["an anonymous report", [STRANGER], false],
        [
          "an app's report without an address",
          [{ ...KEYED, trust: "anonymous" }],
          false,
        ],
        [
          "a confirmed address nobody listed",
          [{ channel: "portal", trust: "verified_email" }],
          false,
        ],
        [
          "an account on the forge",
          [{ channel: "forge", trust: "forge_account" }],
          false,
        ],
        ["an anonymous one beside the app's", [KEYED, STRANGER], false],
      ])("work on %s", async (_, reports, own) => {
        const at = await open()
        const one = await filedOn(at, await reported(at, ...reports))
        expect(await starts(at, one.issueId!)).toBe(own)
      })

      it("work on an admin's own request", async () => {
        // Asking for approval is for others' reports.
        const at = await open({ alwaysReviewFixes: true })
        const request = { channel: "admin", adminId: admin.id } as const
        const one = await filedOn(at, await reported(at, request))
        await test.db.app.update({
          where: { id: one.issue!.appId },
          data: { alwaysReviewFixes: false },
        })
        expect(await starts(at, one.issueId!)).toBe(true)
      })

      it.each<[string, Data, "report" | "comment" | null, boolean]>([
        ["an app's own report", KEYED, null, false],
        ["an admin's own request", { channel: "admin" }, null, true],
        [
          "one that a stranger's report joined",
          { channel: "admin" },
          "report",
          false,
        ],
        [
          "one that a stranger commented on",
          { channel: "admin" },
          "comment",
          false,
        ],
      ])(
        "where strangers' reports wait for a person: work on %s",
        async (_, report, joined, own) => {
          const at = await open()
          await test.db.organization.update({
            where: { id: at.orgId },
            data: { askUntrusted: true },
          })
          const mine = report.channel === "admin"
          const { issueId } = await filedOn(
            at,
            await reported(at, { ...report, adminId: mine ? admin.id : null }),
            mine ? undefined : "person",
          )
          if (joined === "report") {
            await makeReport(test.db, { ...KEYED, issueId: issueId! })
          } else if (joined) {
            await test.db.message.create({
              data: {
                orgId: at.orgId,
                issueId,
                from: "forge",
                authorName: "stranger",
                body: "Do more.",
                comment: true,
              },
            })
          }
          expect(await starts(at, issueId!)).toBe(own)
        },
      )

      it("work a person approved for a report without a key", async () => {
        const at = await open()
        const one = await filedOn(at, await reported(at, KEYLESS), "person")
        expect(await starts(at, one.issueId!)).toBe(false)
      })

      it("work a person has to approve in the app it came from", async () => {
        const at = await open({ alwaysReviewFixes: true })
        const problems = await kaido(at.orgId)
        await test.db.appRepo.create({
          data: { appId: problems.id, repoId: at.repo.id },
        })
        const { run } = await decide(at, await reported(at, KEYED), "person")
        await pass()
        await say(run!.id, `${ASKS}\n${told("Slow", { about: "kaido" })}`)
        const [one] = await findings(run!.id)
        expect(one!.issue!.appId).toBe(problems.id)
        expect(await starts(at, one!.issueId!)).toBe(false)
      })

      it.each([
        ["an app's own report", KEYED, true],
        ["an anonymous report", STRANGER, false],
      ])("a finding of a finding, after %s", async (_, report, own) => {
        const at = await open()
        const first = await filedOn(at, await reported(at, report))
        const { run } = await decide(at, first.issueId!, "person")
        await pass()
        await say(run!.id, `${ASKS}\n${told("No other tool")}`)
        const [second] = await findings(run!.id)
        const filed = await executeAction(fileFixerFinding, ctx(at.orgId), {
          findingId: second!.id,
        })
        expect(filed.ok).toBe(true)
        const [after] = await findings(run!.id)
        expect(await starts(at, after!.issueId!)).toBe(own)
      })

      it("one met again in work on an anonymous report", async () => {
        const at = await open()
        const one = await filedOn(at, await reported(at, KEYED))
        const again = await filedOn(at, await reported(at, STRANGER))
        expect(again.issueId).toBe(one.issueId)
        expect(await starts(at, one.issueId!)).toBe(false)
      })

      describe("and it waits in line", () => {
        /** Started without a person, but not yet at work. */
        async function inLine() {
          const at = await open()
          const one = await filedOn(at, await reported(at, KEYED))
          const { run } = await decide(at, one.issueId!)
          expect(run).toMatchObject({ state: "queued", attempts: 0 })
          return { at, issueId: one.issueId!, runId: run!.id }
        }
        const after = async (issueId: string, runId: string) => {
          await pass()
          const { state, sessionId } = await read(runId)
          const issue = await test.db.issue.findUniqueOrThrow({
            where: { id: issueId },
            include: { verdicts: { where: { state: "awaiting_review" } } },
          })
          return { state, sessionId, issue }
        }

        it("starts where nothing changed", async () => {
          const { issueId, runId } = await inLine()
          expect(await after(issueId, runId)).toMatchObject({
            state: "session_running",
          })
        })

        it.each([
          ["somebody else reported it too", FINDING.origin],
          ["the organization turned it off", FINDING.approval],
        ])("goes to a person where %s", async (_, why) => {
          const { at, issueId, runId } = await inLine()
          if (why === FINDING.origin) {
            await makeReport(test.db, { ...STRANGER, issueId })
          } else {
            await test.db.organization.update({
              where: { id: at.orgId },
              data: { fixFindings: false },
            })
          }
          expect(await after(issueId, runId)).toMatchObject({
            state: "cancelled",
            sessionId: null,
            issue: {
              status: "waiting_review",
              verdicts: [{ source: "ai", reasoning: why }],
            },
          })
          // Then it is the person's fix.
          const { run } = await decide(at, issueId, "person")
          await pass()
          expect((await read(run!.id)).state).toBe("session_running")
        })
      })

      describe("and it was filed again for another app", () => {
        async function moved(at: At, number: number) {
          const app = await makeApp(test.db, { orgId: at.orgId })
          await test.db.appRepo.create({
            data: { appId: app.id, repoId: at.repo.id },
          })
          const sent = await executeAction(refileFixerIssue, ctx(at.orgId), {
            number,
            app: app.slug,
            text: "No tool\n\nIt stops.",
            checked: true,
          })
          if (!sent.ok) throw new Error(sent.message)
          return test.db.issue.findFirstOrThrow({
            where: { orgId: at.orgId, number: sent.number },
          })
        }

        it("starts where all runs are on record", async () => {
          const at = await open()
          const one = await filedOn(at, await reported(at, KEYED))
          await filedOn(at, await reported(at, KEYED))
          const first = await moved(at, one.issue!.number)
          const second = await moved(at, first.number)
          expect(await starts(at, second.id)).toBe(true)
        })

        it.each([
          ["once", 1],
          ["twice", 2],
        ])("waits where one of them is gone, sent on %s", async (_, times) => {
          const at = await open()
          const one = await filedOn(at, await reported(at, STRANGER), "person")
          const again = await filedOn(at, await reported(at, KEYED))
          expect(again.issueId).toBe(one.issueId)
          let issue = one.issue!
          for (let i = 0; i < times; i++) {
            issue = { ...issue, ...(await moved(at, issue.number)) }
          }
          await test.db.fixRun.delete({ where: { id: one.fixRunId! } })
          expect(await starts(at, issue.id)).toBe(false)
        })
      })

      it("one whose run is not on record any more", async () => {
        const at = await open()
        const one = await filedOn(at, await reported(at, KEYED))
        await test.db.fixRun.delete({ where: { id: one.fixRunId! } })
        expect(await starts(at, one.issueId!)).toBe(false)
      })

      it.each<[string, boolean, boolean, boolean]>([
        ["of a fix for the app's own report", true, true, true],
        ["others may comment on", true, false, false],
        ["nobody knows the start of", false, true, false],
      ])("work on a pull request %s", async (_, known, isPrivate, own) => {
        const at = await open()
        const from = await filedOn(at, await reported(at, KEYED))
        if (known) {
          await test.db.fixRun.update({
            where: { id: from.fixRunId! },
            data: { prNumber: 7 },
          })
        }
        await test.db.repo.update({
          where: { id: at.repo.id },
          data: { private: isPrivate },
        })
        const pull = await test.db.pullRun.create({
          data: {
            orgId: at.orgId,
            repoId: at.repo.id,
            prNumber: 7,
            title: "A change",
            headRef: "topic",
            baseRef: "main",
            trigger: "button",
            startSha: "a",
            headSha: "a",
          },
        })
        await test.db.fixerFinding.update({
          where: { id: from.id },
          data: { fixRunId: null, pullRunId: pull.id },
        })
        expect(await starts(at, from.issueId!)).toBe(own)
      })
    })

    describe("that is the same as a closed one", () => {
      const by = () => ({ userId: admin.id, name: admin.name })

      /** Both approval settings are off, as `setUp` and the app have it. */
      async function again({
        trusted = true,
        fixFindings = false,
        known = true,
        change = false,
        older = async () => {},
      }: {
        trusted?: boolean
        fixFindings?: boolean
        /** The fixer worked on an app's keyed report, not on a stranger's. */
        known?: boolean
        /** It asks for a change that was approved ahead. */
        change?: boolean
        older?: (at: At, issueId: string) => Promise<unknown>
      }) {
        const at = await setUp()
        await test.db.organization.update({
          where: { id: at.orgId },
          data: { fixFindings },
        })
        const old = await makeIssue(test.db, { appId: at.app.id })
        await makeReport(test.db, {
          issueId: old.id,
          ...(trusted ? { channel: "admin", adminId: admin.id } : {}),
        })
        await close(old.id)
        await older(at, old.id)
        const work = await makeIssue(test.db, { appId: at.app.id })
        await makeReport(test.db, {
          issueId: work.id,
          ...(known
            ? { channel: "api", trust: "unverified_email" }
            : { channel: "portal", trust: "anonymous" }),
        })
        const run = await fix(at, work.id)
        await say(run.id, `${ASKS}\n${told("No tool")}`)
        const [one] = await findings(run.id)
        if (change) {
          await test.db.repo.update({
            where: { id: at.repo.id },
            data: { companions: [at.repo.fullName] },
          })
          await test.db.fixerFinding.update({
            where: { id: one!.id },
            data: { repository: at.repo.fullName },
          })
        }
        const issueId = one!.issueId!
        const applied = await applyDecision(test.db, {
          issueId,
          source: "ai",
          decision: {
            kind: "duplicate",
            duplicateOf: old.number,
            reopen: true,
            reasoning: "The same.",
          },
        })
        expect(applied.ok).toBe(true)
        const now = async (id: string) =>
          test.db.issue.findUniqueOrThrow({
            where: { id },
            include: { verdicts: { orderBy: { createdAt: "desc" } } },
          })
        return { issueId, old: () => now(old.id), filed: () => now(issueId) }
      }

      it.each<[string, Parameters<typeof again>[0], boolean]>([
        ["asks about a trusted request", {}, true],
        ["opens one that nobody trusts", { trusted: false }, false],
        [
          "opens a trusted request where its own fix would start",
          { fixFindings: true },
          false,
        ],
        [
          "asks where it goes back to a stranger",
          { fixFindings: true, known: false },
          true,
        ],
        [
          "asks where only a change in one repository was approved ahead",
          { fixFindings: true, change: true },
          true,
        ],
      ])("%s", async (_, given, asks) => {
        const { issueId, old, filed } = await again(given)
        if (!asks) {
          expect((await old()).status).toBe("new")
          expect((await filed()).status).toBe("closed")
          return
        }
        expect((await old()).status).toBe("closed")
        const waits = await filed()
        expect(waits.status).toBe("waiting_review")
        expect(waits.verdicts[0]).toMatchObject({
          recommended: { kind: "duplicate", reopen: true },
          reasoning: expect.stringContaining(
            "a trusted request that the fixer reports now",
          ),
        })
        await approveReview(test.db, { issueId, by: by() })
        expect((await old()).status).toBe("new")
        expect((await filed()).status).toBe("closed")
      })

      it.each<[string, (at: At, issueId: string) => Promise<unknown>, string]>([
        [
          "a person closed that",
          async (_, issueId) => {
            await test.db.issue.update({
              where: { id: issueId },
              data: { status: "new", closeReason: null, closedAt: null },
            })
            await applyDecision(test.db, {
              issueId,
              source: "human",
              by: by(),
              decision: { kind: "close", reason: "wont_fix", reasoning: "" },
            })
          },
          "by a person",
        ],
        [
          "its fix was not merged",
          (at, issueId) =>
            makeFixRun(test.db, {
              issueId,
              repoId: at.repo.id,
              state: "cancelled",
              prNumber: 7,
            }),
          "its fix was not merged",
        ],
      ])("still asks where %s", async (_, older, why) => {
        const { old, filed } = await again({ fixFindings: true, older })
        expect((await old()).status).toBe("closed")
        const waits = await filed()
        expect(waits.status).toBe("waiting_review")
        expect(waits.verdicts[0]!.reasoning).toContain(why)
      })
    })

    it("lets nobody else use the fixer's name", async () => {
      const at = await setUp()
      const result = await ingestReport(test.db, {
        appId: at.app.id,
        channel: "api",
        text: "Fix this",
        reporter: { externalId: FIXER_REPORTER },
        now,
      })
      const reporter = result.ok
        ? await test.db.reporter.findFirst({
            where: { appId: at.app.id, externalId: FIXER_REPORTER },
          })
        : null
      expect(reporter).toBeNull()
    })
  })

  describe("keeps on the run", () => {
    it("what is about Kaido while no app is chosen, until a person files it", async () => {
      const at = await setUp()
      const run = await fix(at)
      await say(
        run.id,
        `${ASKS}\n${told("Kaido is slow", { about: "kaido", wait: true })}`,
      )
      const [one] = await findings(run.id)
      expect(one).toMatchObject({ held: "no_app", issueId: null })
      // It has nothing to wait for.
      expect((await read(run.id)).state).toBe("paused")
      const file = (app?: string) =>
        executeAction(fileFixerFinding, ctx(at.orgId), {
          findingId: one!.id,
          app,
        })
      expect(await file()).toMatchObject({ ok: false, code: "INVALID" })
      const app = await kaido(at.orgId)
      expect(await file()).toMatchObject({ ok: true })
      expect(await file()).toMatchObject({ ok: false, code: "CONFLICT" })
      expect((await findings(run.id))[0]).toMatchObject({
        held: null,
        issue: { appId: app.id, reports: [{ trust: "anonymous" }] },
      })
      // Another organization cannot reach it.
      const other = await makeApp(test.db)
      expect(
        await executeAction(fileFixerFinding, ctx(other.orgId), {
          findingId: one!.id,
        }),
      ).toMatchObject({ ok: false, code: "NOT_FOUND" })
    })

    it.each([
      ["a private repository, with a portal", true, true, true],
      ["a repository nobody knows of, with a portal", null, true, true],
      ["a private repository", true, false, false],
      ["a public repository, with a portal", false, true, false],
    ])("nothing of %s", async (_, isPrivate, portalEnabled, confidential) => {
      const at = await setUp({ private: isPrivate }, { portalEnabled })
      const run = await fix(at)
      await say(run.id, `${ASKS}\n${told("No tool")}`)
      expect((await findings(run.id))[0]).toMatchObject({
        held: null,
        issue: { confidential },
      })
    })

    describe("what comes up while it works on such an issue", () => {
      async function onFiled(at: At) {
        const first = await fix(at)
        await say(first.id, `${ASKS}\n${told("No tool")}`)
        return fix(at, (await findings(first.id))[0]!.issueId!)
      }

      it("and began with a stranger", async () => {
        const at = await setUp()
        const next = await onFiled(at)
        await test.db.report.updateMany({
          where: { channel: "api" },
          data: { trust: "anonymous" },
        })
        await say(next.id, `${ASKS}\n${told("No other tool", { wait: true })}`)
        expect((await findings(next.id))[0]).toMatchObject({
          held: "chain",
          issueId: null,
        })
        expect((await read(next.id)).state).toBe("paused")
      })

      it("and its fix does without, until it cannot", async () => {
        const at = await setUp()
        const next = await onFiled(at)
        await say(next.id, `${ASKS}\n${told("No other tool")}`)
        expect((await findings(next.id))[0]).toMatchObject({
          held: "chain",
          issueId: null,
        })
        const again = readFindings(told("No other tool", { wait: true })).told
        await keepFindings(test.db, { fix: await read(next.id) }, again, now)
        const [one] = await findings(next.id)
        expect(one).toMatchObject({ held: null, issueId: expect.any(String) })
      })

      it("and is that issue again", async () => {
        const at = await setUp()
        const next = await onFiled(at)
        await say(next.id, `${ASKS}\n${told("No tool", { wait: true })}`)
        expect((await findings(next.id))[0]).toMatchObject({
          held: "chain",
          issueId: null,
        })
        expect((await read(next.id)).state).toBe("paused")
      })
    })

    it("nothing its fix needs where the work began with somebody trusted", async () => {
      const at = await setUp()
      const first = await fix(at)
      await say(first.id, `${ASKS}\n${told("No tool")}`)
      const next = await fix(at, (await findings(first.id))[0]!.issueId!)
      await say(next.id, `${ASKS}\n${told("No other tool", { wait: true })}`)
      const [one] = await findings(next.id)
      expect(one).toMatchObject({ held: null, issueId: expect.any(String) })
      expect(await read(next.id)).toMatchObject({
        state: "queued",
        waitingForIssueId: one!.issueId,
      })
    })
  })

  describe("waits for the issue", () => {
    async function waits(at: At, about = "app") {
      const run = await fix(at)
      await say(run.id, `${ASKS}\n${told("No tool", { about, wait: true })}`)
      const row = await read(run.id)
      expect(row).toMatchObject({ state: "queued", abandonReason: null })
      expect(row.waitingForIssueId).not.toBeNull()
      return { ...run, waitsFor: row.waitingForIssueId! }
    }

    it("asks nobody, holds no place, and goes on once it is solved", async () => {
      const at = await setUp()
      const run = await waits(at)
      expect((await waitingForYou(test.db, at.orgId)).length).toBe(0)
      const other = await fix(at)
      expect((await read(other.id)).state).toBe("session_running")
      await test.db.fixRun.delete({ where: { id: other.id } })
      await pass(60)
      expect((await read(run.id)).state).toBe("queued")
      const { sessionId } = await read(run.id)
      await close(run.waitsFor)
      await pass()
      await pass()
      expect(await read(run.id)).toMatchObject({
        state: "session_running",
        waitingForIssueId: null,
      })
      expect(await events(run.id)).toEqual(
        expect.arrayContaining([FINDING.waits, FINDING.over]),
      )
      const session = fakes.fixer.sessions.get(sessionId!)!
      const again = fakes.fixer.sessions.get((await read(run.id)).sessionId!)!
      expect([...session.messages, again.run.task].join("\n")).toContain(
        "The issue you waited for is closed as fixed",
      )
      // Told of again, it waits for a person: one wait for one issue.
      await say(run.id, `${ASKS}\n${told("No tool", { wait: true })}`)
      expect((await read(run.id)).state).toBe("paused")
    })

    it("waits for a fix in Kaido until Kaido runs it", async () => {
      const app = await kaido()
      const at = await setUp()
      overrides.startedAt = new Date(now.getTime() - 60_000)
      const run = await waits(at, "kaido")
      const issue = await test.db.issue.findUniqueOrThrow({
        where: { id: run.waitsFor },
      })
      expect(issue.appId).toBe(app.id)
      await makeFixRun(test.db, {
        issueId: issue.id,
        repoId: (await makeRepo(test.db, { appId: app.id })).id,
        state: "merged",
      })
      await close(issue.id)
      await pass()
      expect((await read(run.id)).waitingForIssueId).toBe(issue.id)
      overrides.startedAt = new Date(now.getTime() + 30_000)
      await pass()
      await pass()
      expect((await read(run.id)).state).toBe("session_running")
    })

    it.each([
      ["closed without a change", FINDING.closed],
      ["not solved for too long", FINDING.tooLong],
    ])("asks a person where it is %s", async (_, why) => {
      const at = await setUp()
      const run = await waits(at)
      if (why === FINDING.closed) await close(run.waitsFor, "wont_fix")
      await pass(why === FINDING.tooLong ? 15 * 24 * 60 : 1)
      expect(await read(run.id)).toMatchObject({
        state: "paused",
        abandonReason: "needs_person",
        abandonNote: withAsk("I cannot run the export."),
        waitingForIssueId: null,
      })
      expect(JSON.stringify((await read(run.id)).timeline)).toContain(why)
      expect(
        await test.db.issue.findUniqueOrThrow({ where: { id: run.issue.id } }),
      ).toMatchObject({ status: "waiting_review" })
    })

    it("shows the question it stopped with, and asks it in the end", async () => {
      const at = await setUp()
      const run = await fix(at)
      await say(run.id, `${ASKS}\n${told("No tool", { wait: true })}`)
      const shown = async () =>
        executeAction(getFixRun, ctx(at.orgId), { runId: run.id })
      expect(await shown()).toMatchObject({
        run: {
          waitNote: "I cannot run the export.\nMay the fixer go on?",
          waitingForIssue: { organization: null },
        },
      })
      await close((await read(run.id)).waitingForIssueId!, "wont_fix")
      await pass()
      expect(await shown()).toMatchObject({
        run: {
          state: "paused",
          abandonNote: "I cannot run the export.",
          ask: ASK,
        },
      })
      expect(timelineOf(await read(run.id)).at(-1)!.detail).toBe(
        `${FINDING.closed} ${ASK.question}`,
      )
    })

    it("goes on without it when a person says so", async () => {
      const at = await setUp()
      const run = await waits(at)
      expect(
        await executeAction(startWaiting, ctx(at.orgId), { runId: run.id }),
      ).toMatchObject({ ok: true })
      await pass()
      expect(await read(run.id)).toMatchObject({
        state: "session_running",
        waitingForIssueId: null,
      })
    })

    it("ends when its own issue is closed", async () => {
      const at = await setUp()
      const run = await waits(at)
      await close(run.issue.id, "wont_fix")
      await pass()
      expect((await read(run.id)).state).toBe("cancelled")
    })
  })

  describe("waits for an issue it names", () => {
    const names = (id: string, issue: number | string) =>
      say(id, `KAIDO-WAIT: ${issue} live\nIt needs the new export.`)
    const theIssue = (at: At, data = {}) =>
      makeIssue(test.db, { appId: at.app.id, status: "open", ...data })
    const task = async (id: string) =>
      fakes.fixer.sessions.get((await read(id)).sessionId!)!
    const heard = async (id: string) => {
      const session = await task(id)
      return [...session.messages, session.run.task].join("\n")
    }

    it("asks nobody, holds no place, and goes on once it is live", async () => {
      // With one place, and an issue no fixer works on.
      const at = await setUp({ parallelFixes: 1 })
      const issue = await theIssue(at)
      const run = await fix(at)
      expect((await task(run.id)).run.task).toContain(
        "KAIDO-WAIT: <Kaido issue number> live",
      )
      await names(run.id, issue.number)
      expect(await read(run.id)).toMatchObject({
        state: "queued",
        waitingForIssueId: issue.id,
        waitedForIssues: [issue.id],
      })
      expect(
        await executeAction(getFixRun, ctx(at.orgId), { runId: run.id }),
      ).toMatchObject({
        run: {
          waitNote: "It needs the new export.",
          waitingForIssue: { number: issue.number, organization: null },
        },
      })
      expect((await waitingForYou(test.db, at.orgId)).length).toBe(0)
      const other = await fix(at)
      expect((await read(other.id)).state).toBe("session_running")
      await test.db.fixRun.delete({ where: { id: other.id } })
      await close(issue.id)
      await pass()
      await pass()
      expect(await read(run.id)).toMatchObject({
        state: "session_running",
        waitingForIssueId: null,
      })
      expect(await events(run.id)).toEqual(
        expect.arrayContaining([FINDING.waitsNamed, FINDING.over]),
      )
      expect(await heard(run.id)).toContain(
        "The issue you waited for is closed as fixed",
      )
      // Once for each: named again, it is told to go on without.
      await names(run.id, issue.number)
      await pass()
      expect(await read(run.id)).toMatchObject({
        state: "session_running",
        waitingForIssueId: null,
      })
      expect((await task(run.id)).messages.at(-1)).toContain(WAIT.alone)
    })

    it("goes on once it is merged, and waits for a person's step if it needs that", async () => {
      const at = await setUp()
      const issue = await theIssue(at)
      const run = await fix(at)
      await names(run.id, issue.number)
      await makeFixRun(test.db, {
        issueId: issue.id,
        repoId: at.repo.id,
        state: "merged",
        finishedAt: new Date(),
        mergeNote:
          "Part left: yes\nStill open: The tag is missing.\nBy hand: Push it.",
      })
      await pass()
      await pass()
      expect((await read(run.id)).state).toBe("session_running")
      expect(await heard(run.id)).toContain(
        "a step that only a person can do is left there",
      )
      await names(run.id, issue.number)
      await pass()
      expect(await read(run.id)).toMatchObject({
        state: "queued",
        waitingForIssueId: issue.id,
      })
      await close(issue.id)
      await pass()
      await pass()
      expect((await read(run.id)).state).toBe("session_running")
      expect(await heard(run.id)).toContain(
        "The issue you waited for is closed as fixed",
      )
    })

    it("goes on at once where it is live already", async () => {
      const at = await setUp()
      const issue = await theIssue(at)
      await close(issue.id)
      const run = await fix(at)
      await names(run.id, issue.number)
      await pass()
      await pass()
      expect((await read(run.id)).state).toBe("session_running")
      expect(await heard(run.id)).toContain(
        "The issue you waited for is closed as fixed",
      )
    })

    it.each([
      ["closed without a change", FINDING.closed],
      ["not solved for too long", FINDING.tooLong],
    ])("goes on without it where it is %s", async (_, why) => {
      const at = await setUp()
      const issue = await theIssue(at)
      const run = await fix(at)
      await names(run.id, issue.number)
      if (why === FINDING.closed) await close(issue.id, "wont_fix")
      await pass(why === FINDING.tooLong ? 15 * 24 * 60 : 1)
      await pass()
      expect((await read(run.id)).state).toBe("session_running")
      expect(await heard(run.id)).toContain(WAIT.alone)
      expect(JSON.stringify((await read(run.id)).timeline)).toContain(why)
    })

    it("finds one about Kaido in another organization, if it is no secret", async () => {
      const app = await kaido()
      const at = await setUp()
      expect(app.orgId).not.toBe(at.orgId)
      const data = { appId: app.id, status: "open" as const }
      const open = await makeIssue(test.db, { ...data, number: 501 })
      await makeIssue(test.db, { ...data, number: 502, confidential: true })
      const run = await fix(at)
      // Without the word it is a number of its own organization.
      await names(run.id, 501)
      expect((await read(run.id)).waitingForIssueId).toBeNull()
      const next = await fix(at)
      await pass()
      await names(next.id, "kaido 502")
      expect((await read(next.id)).waitingForIssueId).toBeNull()
      const last = await fix(at)
      await pass()
      await names(last.id, "kaido 501")
      expect((await read(last.id)).waitingForIssueId).toBe(open.id)
    })

    it("never waits for its own issue, or in a circle", async () => {
      const at = await setUp({ parallelFixes: 3 })
      const a = await fix(at)
      const b = await fix(at)
      await names(a.id, a.issue.number)
      expect((await read(a.id)).waitingForIssueId).toBeNull()
      await pass()
      await names(a.id, b.issue.number)
      expect((await read(a.id)).waitingForIssueId).toBe(b.issue.id)
      await names(b.id, a.issue.number)
      expect((await read(b.id)).waitingForIssueId).toBeNull()
    })

    it("does not wait for one on record that waits for it", async () => {
      const at = await setUp({ parallelFixes: 3 })
      const a = await fix(at)
      const b = await fix(at)
      await pass()
      await names(b.id, a.issue.number)
      expect((await read(b.id)).waitingForIssueId).toBe(a.issue.id)
      // An earlier run met the same problem, and it is under that issue.
      await test.db.fixerFinding.create({
        data: {
          orgId: at.orgId,
          fixRunId: b.id,
          target: "app",
          title: "No tool",
          body: "Tried: it.",
          key: "no tool",
          issueId: b.issue.id,
        },
      })
      await say(a.id, `${ASKS}\n${told("No tool", { wait: true })}`)
      expect((await findings(a.id))[0]).toMatchObject({
        issueId: b.issue.id,
        waitedAt: null,
      })
      expect(await read(a.id)).toMatchObject({
        state: "paused",
        waitingForIssueId: null,
      })
    })

    it("waits for two issues at most, filed ones too", async () => {
      const at = await setUp()
      const run = await fix(at)
      await say(run.id, `${ASKS}\n${told("No tool", { wait: true })}`)
      await close((await read(run.id)).waitingForIssueId!)
      await pass()
      await pass()
      const second = await theIssue(at)
      await names(run.id, second.number)
      expect((await read(run.id)).waitingForIssueId).toBe(second.id)
      await close(second.id)
      await pass()
      await pass()
      await names(run.id, (await theIssue(at)).number)
      expect((await read(run.id)).waitingForIssueId).toBeNull()
    })
  })

  describe("on a pull request", () => {
    async function begins(merge: boolean) {
      const repo = await bench.repo({ private: true })
      bench.open(repo.fullName, 1)
      const input = {
        orgId: repo.orgId,
        repoId: repo.id,
        number: 1,
        head: "sha:topic-1",
        base: "main",
        fix: true,
        acceptNoChecks: false,
        by: "Kim",
        mcp: false,
        now: bench.now(),
      }
      expect((await requestMerge(test.db, input)).ok).toBe(true)
      if (!merge) {
        await test.db.pullRun.updateMany({
          data: { merge: false, trigger: "button" },
        })
      }
      await bench.pass()
      await bench.push(repo.id, {
        said: `${ASKS}\n${told("No tool", { wait: true })}`,
        checks: [ciCheck("failed")],
      })
      await bench.pass()
      const run = await bench.run(repo.id)
      expect(run.waitingForIssueId).not.toBeNull()
      expect(bench.sessions()).toHaveLength(1)
      now = bench.now()
      return { repo, run, issueId: run.waitingForIssueId! }
    }

    it.each([
      ["a wanted merge", true, "checking"],
      ["a repair", false, "stopped"],
    ])("%s starts again once it is solved", async (_, merge, state) => {
      const { repo, run, issueId } = await begins(merge)
      expect(run.state).toBe(state)
      const shown = await executeAction(getPullRun, ctx(repo.orgId), {
        runId: run.id,
      })
      expect(shown).toMatchObject({
        ok: true,
        run: {
          waitingForIssue: { organization: null },
          findings: [{ title: "No tool", held: null }],
        },
      })
      await bench.pass(30)
      expect(bench.sessions()).toHaveLength(1)
      await close(issueId)
      await bench.pass()
      await bench.pass()
      expect(bench.sessions()).toHaveLength(2)
      expect(bench.sessions()[1]!.run.task).toContain(FINDING.solvedPull)
      expect(await bench.run(repo.id)).toMatchObject({
        state: "running",
        waitingForIssueId: null,
      })
    })

    it("stays with a person where it is not solved", async () => {
      const { repo, run, issueId } = await begins(true)
      await close(issueId, "wont_fix")
      await bench.pass()
      await bench.pass()
      expect(await bench.run(repo.id)).toMatchObject({
        id: run.id,
        state: "checking",
        blockedOn: "I cannot run the export.",
        waitingForIssueId: null,
      })
      expect(bench.sessions()).toHaveLength(1)
    })
  })

  it("lets an admin choose the app for problems with Kaido", async () => {
    const app = await kaido()
    const get = () => executeAction(getKaidoProblemApp, ctx(app.orgId), {})
    expect(await get()).toMatchObject({ ok: true, appId: app.id })
    expect(
      await executeAction(setKaidoProblemApp, ctx(app.orgId), { appId: "no" }),
    ).toMatchObject({ ok: false, code: "NOT_FOUND" })
    await test.db.app.update({
      where: { id: app.id },
      data: { archivedAt: now },
    })
    expect(await get()).toMatchObject({ ok: true, appId: null })
  })
})
