import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { cardOfIssue } from "@/lib/core/cards/read"
import type { ActionCtx } from "@/lib/core/contracts/action"
import { shortRepo } from "@/lib/core/issues/labels"
import { reopenIssue } from "@/lib/core/issues/manage"
import { applyDecision } from "@/lib/core/review/execute"
import { fixRunSettled } from "@/lib/core/review/hooks"
import { hashToken } from "@/lib/core/security/tokens"
import { BUTTON, QUESTION } from "@/lib/strings/cards"
import { TRY_AGAIN } from "@/lib/strings/state"
import { paths } from "@/lib/core/urls"
import { createTestDb, type TestDb } from "@/test/db"
import {
  makeAdmin,
  makeApp,
  makeFixRun,
  makeIssue,
  makeOrg,
  makeRepo,
  makeReport,
} from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"

import { sendKeys } from "./findings"
import { pullRequestMerged } from "./hooks"
import { queueFixRun } from "./queue"
import { tick } from "./tick"

/** A merged fix that does not solve all of its issue. */

const NOTE = "KAIDO-NOTE\nWhat: Imports recover sooner.\nChecked: a test."
const OPEN = "The import still stalls. The queue has to be bounded."
const PARTLY = `${NOTE}\nPart left: yes\nStill open: ${OPEN}`

const elsewhere = (mark: string, repo: string, title: string) =>
  `${mark}: ${repo}\nTitle: ${title}\nNeeded: both sides use it.\nChange: one line.`

describe("a merged fix", () => {
  let test: TestDb
  let fakes: ReturnType<typeof useFakes>
  let now: Date
  let admin: ActionCtx["admin"]

  beforeAll(async () => {
    test = await createTestDb()
    admin = await makeAdmin(test.db)
  })
  afterAll(() => test.close())
  beforeEach(async () => {
    resetOverrides()
    fakes = useFakes()
    now = new Date(Date.now() - 24 * 60 * 60_000)
    await test.db.organization.deleteMany()
    await test.db.fixerConnection.deleteMany()
    await test.pg.exec("DELETE FROM queue.jobs")
  })

  async function pass(minutes = 1) {
    now = new Date(now.getTime() + minutes * 60_000)
    await tick(test.db, now)
  }

  const read = (id: string) =>
    test.db.fixRun.findUniqueOrThrow({ where: { id } })
  const taskOf = async (id: string) =>
    fakes.fixer.sessions.get((await read(id)).sessionId!)!.run.task

  /** An app's repository, and one of another app that Kaido does not fix. */
  async function setUp() {
    const { id: orgId } = await makeOrg(test.db, { askUntrusted: false })
    const app = await makeApp(test.db, { orgId })
    const repo = await makeRepo(test.db, { appId: app.id, private: true })
    const shared = await makeRepo(test.db, {
      orgId,
      appId: (await makeApp(test.db, { orgId })).id,
      private: true,
      fixingEnabled: false,
    })
    const issue = await makeIssue(test.db, {
      appId: app.id,
      status: "fix_running",
    })
    await makeReport(test.db, { issueId: issue.id })
    const queued = await queueFixRun(test.db, {
      issueId: issue.id,
      repoId: repo.id,
    })
    if (!queued.ok) throw new Error(queued.message)
    await pass()
    return { orgId, repo, shared, issue, id: queued.fixRun.id }
  }
  type At = Awaited<ReturnType<typeof setUp>>

  /** Its session ends with these words, and a person merges the change. */
  async function mergedWith(at: At, text: string, id = at.id) {
    const branch = `claude/${id}`
    const key = `${at.repo.fullName}:${branch}`
    fakes.forge.branches.add(key)
    fakes.forge.diffs.set(key, {
      files: ["src/a.ts"],
      additions: 1,
      deletions: 0,
    })
    fakes.fixer.set((await read(id)).sessionId!, {
      state: "turn_ended",
      branch,
      lastMessage: { text, at: new Date(now.getTime() + 1000).toISOString() },
    })
    await pass()
    await pass()
    const run = await read(id)
    expect(run.state).toBe("pr_open")
    await pullRequestMerged(test.db, {
      repoId: at.repo.id,
      prNumber: run.prNumber!,
    })
    expect((await read(id)).state).toBe("merged")
  }

  const issueOf = (at: At) =>
    test.db.issue.findUniqueOrThrow({
      where: { id: at.issue.id },
      include: {
        fixRuns: { orderBy: { number: "asc" } },
        verdicts: { where: { state: "awaiting_review" } },
        activity: true,
        notifications: true,
      },
    })
  const card = (at: At) =>
    cardOfIssue(test.db, at.orgId, at.issue.number, new Date())

  it("closes its issue", async () => {
    const at = await setUp()
    expect(await taskOf(at.id)).toContain("\nStill open: ")
    await mergedWith(at, NOTE)
    expect(await issueOf(at)).toMatchObject({
      status: "closed",
      closeReason: "fixed",
      verdicts: [],
    })
  })

  it("closes it after a no, also with words about something else", async () => {
    const at = await setUp()
    await mergedWith(
      at,
      `${NOTE}\nPart left: no\nStill open: A test tool does not build.`,
    )
    expect(await issueOf(at)).toMatchObject({
      status: "closed",
      closeReason: "fixed",
      verdicts: [],
    })
  })

  it("asks in general where a card cannot show what is left", async () => {
    const at = await setUp()
    await mergedWith(
      at,
      `${NOTE}\nPart left: yes\nStill open: The loop in src/a.ts stalls.`,
    )
    const shown = await card(at)
    expect(shown?.question).toBe(TRY_AGAIN.rest)
    expect(shown?.summary).toContain("The loop in src/a.ts stalls.")
    expect(shown?.answers.map(({ label }) => label)).toContain(BUTTON.closeRest)
  })

  it("keeps it open where a part is left, and asks a person about that", async () => {
    const at = await setUp()
    await mergedWith(at, PARTLY)
    const issue = await issueOf(at)
    expect(issue).toMatchObject({
      status: "waiting_review",
      closeReason: null,
      closedAt: null,
      verdicts: [
        {
          reasoning: TRY_AGAIN.open(OPEN),
          recommended: { kind: "fix", repoId: at.repo.id, delivery: "pr" },
        },
      ],
    })
    expect(issue.notifications.map(({ kind }) => kind)).not.toContain("fixed")
    expect(issue.activity.map(({ body }) => body).join("\n")).toContain(
      TRY_AGAIN.inPart,
    )
    const shown = await card(at)
    expect(shown?.question).toBe("The import still stalls. Fix that too?")
    expect(shown?.summary).toContain(TRY_AGAIN.notAll)
    expect(shown?.answers).toMatchObject([
      { label: BUTTON.fix },
      {
        label: "No, close it",
        act: { do: "decide", decision: { kind: "close", reason: "fixed" } },
      },
    ])

    // Nothing starts by itself, and nothing is asked twice.
    await fixRunSettled(test.db, at.id)
    for (let n = 0; n < 5; n++) await pass(10)
    const later = await issueOf(at)
    expect(later.fixRuns).toHaveLength(1)
    expect(later.verdicts.map(({ id }) => id)).toEqual([issue.verdicts[0]!.id])
  })

  it("does the rest in a run of its own after a yes, which then closes it", async () => {
    const at = await setUp()
    await mergedWith(at, PARTLY)
    const yes = await applyDecision(test.db, {
      issueId: at.issue.id,
      source: "human",
      by: { userId: admin.id, name: admin.name },
      decision: { kind: "fix", repoId: at.repo.id, reasoning: "" },
    })
    expect(yes.ok).toBe(true)
    now = new Date()
    await pass()
    const [, second, ...more] = (await issueOf(at)).fixRuns
    expect(more).toEqual([])
    const task = await taskOf(second!.id)
    expect(task).toContain("do not make the merged change again")
    expect(task).toContain(OPEN)
    await mergedWith(at, NOTE, second!.id)
    expect(await issueOf(at)).toMatchObject({
      status: "closed",
      closeReason: "fixed",
    })
  })

  it("leaves it to another fix of the issue that is at work", async () => {
    const at = await setUp()
    await makeFixRun(test.db, {
      issueId: at.issue.id,
      repoId: at.shared.id,
      state: "pr_open",
      prNumber: 900,
    })
    await mergedWith(at, PARTLY)
    expect(await issueOf(at)).toMatchObject({
      status: "fix_running",
      verdicts: [],
    })
  })

  it("asks about a change elsewhere that it needs and nobody filed", async () => {
    const at = await setUp()
    const title = "Send the limit along"
    await mergedWith(
      at,
      `${NOTE}\n${elsewhere("KAIDO-CHANGE", at.shared.fullName, title)}`,
    )
    expect(
      await test.db.fixerFinding.findFirstOrThrow({
        where: { fixRunId: at.id },
      }),
    ).toMatchObject({ held: "no_repo", issueId: null })
    // Another fix here would do the same again.
    expect(await issueOf(at)).toMatchObject({
      status: "waiting_review",
      verdicts: [
        {
          reasoning: `${TRY_AGAIN.needs(at.shared.fullName, title)}. ${TRY_AGAIN.notSetUp(at.shared.fullName)}`,
          recommended: { kind: "close", reason: "fixed" },
        },
      ],
    })
    const shown = await card(at)
    expect(shown?.question).toBe(QUESTION.close_fixed)
    expect(shown?.summary).toContain(title)
    expect(shown?.answers).toContainEqual(
      expect.objectContaining({
        act: { do: "open", url: paths.fixSetup(at.shared.id) },
      }),
    )
  })

  it.each([
    ["files it and closes one a fixer filed for somebody trusted", false],
    ["asks about it on one a fixer filed for a stranger", true],
  ])("%s", async (_, stranger) => {
    const at = await setUp()
    await test.db.repo.update({
      where: { id: at.shared.id },
      data: { fixingEnabled: true },
    })
    // The issue is what the fixer filed in work on another one.
    const root = await makeIssue(test.db, {
      appId: at.issue.appId,
      status: "closed",
    })
    await makeReport(test.db, {
      issueId: root.id,
      ...(stranger ? { trust: "anonymous" } : {}),
    })
    const { id: findingId } = await test.db.fixerFinding.create({
      data: {
        orgId: at.orgId,
        fixRunId: (
          await makeFixRun(test.db, {
            issueId: root.id,
            repoId: at.repo.id,
            state: "merged",
          })
        ).id,
        issueId: at.issue.id,
        target: "app",
        title: "The first part",
        body: "So.",
        key: "the first part",
      },
    })
    await test.db.report.updateMany({
      where: { issueId: at.issue.id },
      data: {
        channel: "fixer",
        trust: "anonymous",
        sendKeyHash: hashToken(sendKeys.filed(findingId)),
      },
    })
    await mergedWith(
      at,
      `${NOTE}\n${elsewhere("KAIDO-CHANGE", at.shared.fullName, "Send the limit along")}`,
    )
    expect(
      await test.db.fixerFinding.findFirstOrThrow({
        where: { fixRunId: at.id },
      }),
    ).toMatchObject(
      stranger
        ? { held: "chain", issueId: null }
        : { held: null, issueId: expect.any(String) },
    )
    expect((await issueOf(at)).status).toBe(
      stranger ? "waiting_review" : "closed",
    )
  })

  it("closes it when what is not filed is a matter of its own", async () => {
    const at = await setUp()
    await mergedWith(
      at,
      `${NOTE}\n${elsewhere("KAIDO-ISSUE", at.shared.fullName, "The same there")}`,
    )
    expect(
      await test.db.fixerFinding.count({
        where: { fixRunId: at.id, held: "no_repo", aside: true },
      }),
    ).toBe(1)
    expect((await issueOf(at)).status).toBe("closed")
  })

  it("names what is not filed beside the part that is left", async () => {
    const at = await setUp()
    await mergedWith(
      at,
      [
        PARTLY,
        elsewhere("KAIDO-ISSUE", at.shared.fullName, "The same there"),
        elsewhere("KAIDO-ISSUE", at.shared.fullName, "And a limit"),
      ].join("\n"),
    )
    const [asked] = (await issueOf(at)).verdicts
    expect(asked!.reasoning).toContain(OPEN)
    expect(asked!.reasoning).toContain(TRY_AGAIN.unfiled(2))
    expect((await card(at))?.summary).toContain("2 problems")
  })

  describe("whose rest belongs in another repository", () => {
    /** Another repository of the same app. */
    const phone = (at: At, data = {}) =>
      makeRepo(test.db, {
        orgId: at.orgId,
        appId: at.issue.appId,
        private: true,
        ...data,
      })
    const rest = (repo: { fullName: string }) =>
      `${NOTE}\nStill open: the button in ${repo.fullName}.`
    const trust = (at: At) =>
      test.db.report.updateMany({
        where: { issueId: at.issue.id },
        data: { channel: "api", trust: "unverified_email" },
      })

    it("goes on there by itself, once, and then closes", async () => {
      const at = await setUp()
      await trust(at)
      const app = await phone(at)
      await mergedWith(at, rest(app))
      const issue = await issueOf(at)
      expect(issue).toMatchObject({ status: "fix_running", verdicts: [] })
      expect(issue.fixRuns).toMatchObject([{}, { repoId: app.id }])
      await fixRunSettled(test.db, at.id)
      await pass()
      const second = (await issueOf(at)).fixRuns[1]!
      expect(second.state).toBe("session_running")
      expect(await taskOf(second.id)).toContain(
        "is merged, in another repository of the team",
      )
      // It names the first one back: nobody is sent to and fro.
      await mergedWith({ ...at, repo: app }, rest(at.repo), second.id)
      expect(await issueOf(at)).toMatchObject({
        status: "waiting_review",
        fixRuns: [{}, {}],
        verdicts: [{ recommended: { kind: "fix", repoId: at.repo.id } }],
      })
    })

    it("asks about it there where a stranger reported it", async () => {
      const at = await setUp()
      const app = await phone(at)
      await test.db.report.updateMany({
        where: { issueId: at.issue.id },
        data: { channel: "portal", trust: "anonymous" },
      })
      await mergedWith(at, rest(app))
      expect(await issueOf(at)).toMatchObject({
        status: "waiting_review",
        fixRuns: [{}],
        verdicts: [{ recommended: { kind: "fix", repoId: app.id } }],
      })
      expect((await card(at))?.question).toBe(
        `The button in ${app.fullName}. Fix that in ${shortRepo(app.fullName)} too?`,
      )
    })

    it("asks where something private could come along", async () => {
      const at = await setUp()
      await trust(at)
      const app = await phone(at, { private: false })
      await mergedWith(at, rest(app))
      expect(await issueOf(at)).toMatchObject({
        status: "waiting_review",
        fixRuns: [{}],
      })
    })

    it("leaves it to the issue that has it already", async () => {
      const at = await setUp()
      await trust(at)
      const app = await phone(at)
      await mergedWith(
        at,
        `${rest(app)}\n${elsewhere("KAIDO-CHANGE", app.fullName, "Add the button")}`,
      )
      expect(await issueOf(at)).toMatchObject({
        status: "closed",
        closeReason: "fixed",
        fixRuns: [{}],
      })
      expect(
        await test.db.issue.count({ where: { status: { not: "closed" } } }),
      ).toBe(1)
    })

    it("asks where the run filed what may be the same", async () => {
      const at = await setUp()
      await trust(at)
      const app = await phone(at)
      await mergedWith(
        at,
        `${rest(app)}\n${elsewhere("KAIDO-ISSUE", "app", "The button is missing")}`,
      )
      const { issue } = await test.db.fixerFinding.findFirstOrThrow({
        where: { fixRunId: at.id },
        include: { issue: true },
      })
      const [asked] = (await issueOf(at)).verdicts
      expect(asked!.reasoning).toContain(TRY_AGAIN.mayBeFiled([issue!.number]))
      expect((await issueOf(at)).fixRuns).toHaveLength(1)
    })

    it("offers to move it to the app that uses that one", async () => {
      const at = await setUp()
      await trust(at)
      await test.db.repo.update({
        where: { id: at.shared.id },
        data: { fixingEnabled: true },
      })
      await mergedWith(at, rest(at.shared))
      expect((await issueOf(at)).verdicts).toMatchObject([
        { recommended: { kind: "fix", repoId: at.shared.id, delivery: "pr" } },
      ])
      expect((await card(at))?.answers[0]?.act).toMatchObject({
        do: "move",
        repoId: at.shared.id,
      })
    })

    it("says which setting is off, and where", async () => {
      const at = await setUp()
      await trust(at)
      const app = await phone(at, { fixingEnabled: false })
      await mergedWith(at, rest(app))
      const [asked] = (await issueOf(at)).verdicts
      expect(asked).toMatchObject({ recommended: { kind: "hold" } })
      expect(asked!.reasoning).toContain(TRY_AGAIN.notSetUp(app.fullName))
      expect((await card(at))?.answers).toContainEqual(
        expect.objectContaining({
          act: { do: "open", url: paths.fixSetup(app.id) },
        }),
      )
    })
  })

  it("asks whether to try again once a person closed and opened it", async () => {
    const at = await setUp()
    await mergedWith(at, PARTLY)
    const by = { userId: admin.id, name: admin.name }
    await applyDecision(test.db, {
      issueId: at.issue.id,
      source: "human",
      by,
      decision: { kind: "close", reason: "fixed", reasoning: "" },
    })
    expect((await issueOf(at)).status).toBe("closed")
    await reopenIssue(test.db, { issueId: at.issue.id, by, now: new Date() })
    expect((await issueOf(at)).verdicts).toMatchObject([
      { reasoning: TRY_AGAIN.reopened },
    ])
  })
})
