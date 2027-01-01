import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import {
  dropFixerFinding,
  fileFixerFinding,
  listUnfiledChanges,
} from "@/lib/core/actions/fix"
import {
  approveSuggestion,
  listReviewQueue,
  setVerdict,
} from "@/lib/core/actions/review"
import { callOf } from "@/lib/core/cards/call"
import { cardOfIssue } from "@/lib/core/cards/read"
import { executeAction, type ActionCtx } from "@/lib/core/contracts/action"
import { shortRepo } from "@/lib/core/issues/labels"
import { reopenIssue } from "@/lib/core/issues/manage"
import { applyDecision } from "@/lib/core/review/execute"
import { fixRunSettled } from "@/lib/core/review/hooks"
import { hashToken } from "@/lib/core/security/tokens"
import { BUTTON } from "@/lib/strings/cards"
import { FINDING } from "@/lib/strings/findings"
import { WHY_HELD, WHY_ISSUE } from "@/lib/strings/why-you"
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

  describe("whose rest only a person can do", () => {
    const STEPS =
      "1. Open the settings of the mail service.\n2. Turn on replies."
    const BY_HAND = `${NOTE}\nPart left: yes\nStill open: Replies are off in the mail service.\nBy hand: ${STEPS}`

    it("shows the steps and asks whether that is done, not for a fix", async () => {
      const at = await setUp()
      await mergedWith(at, BY_HAND)
      expect(await issueOf(at)).toMatchObject({
        status: "waiting_review",
        verdicts: [{ recommended: { kind: "close", reason: "fixed" } }],
      })
      const shown = await card(at)
      expect(shown).toMatchObject({
        question: "Replies are off in the mail service. Is this done now?",
        quote: { label: TRY_AGAIN.steps, text: STEPS },
        whyYou: { text: WHY_ISSUE.byHand },
        answers: [
          {
            label: BUTTON.stepDone,
            act: { do: "decide", decision: { kind: "close", reason: "fixed" } },
          },
          { label: BUTTON.leaveStep, act: { do: "hold" } },
        ],
      })
      expect(shown?.summary).toContain(TRY_AGAIN.stepShort)
      expect(await executeAction(listReviewQueue, ctx(at), {})).toMatchObject({
        items: [
          {
            byHand: STEPS,
            recommended: { kind: "close", reason: "fixed" },
            ask: { options: [{ action: "hold" }] },
          },
        ],
      })
    })

    it("is closed as fixed once that is done", async () => {
      const at = await setUp()
      await mergedWith(at, BY_HAND)
      const { number } = at.issue
      expect(
        await executeAction(approveSuggestion, ctx(at), { number }),
      ).toMatchObject({ ok: true, status: "closed" })
      expect(await issueOf(at)).toMatchObject({ closeReason: "fixed" })
    })

    it("stays open on hold where a person leaves it", async () => {
      const at = await setUp()
      await mergedWith(at, BY_HAND)
      const { input } = callOf((await card(at))!.answers[1]!.act!)!
      expect(
        (await executeAction(setVerdict, ctx(at), input as never)).ok,
      ).toBe(true)
      expect(await issueOf(at)).toMatchObject({
        closedAt: null,
        heldAt: expect.any(Date),
      })
      expect((await card(at))?.question).toBeNull()
    })

    it("starts no fix in a repository that the step names", async () => {
      const at = await setUp()
      await test.db.report.updateMany({
        where: { issueId: at.issue.id },
        data: { channel: "api", trust: "unverified_email" },
      })
      const app = await makeRepo(test.db, {
        orgId: at.orgId,
        appId: at.issue.appId,
        private: true,
      })
      await mergedWith(
        at,
        `${NOTE}\nPart left: yes\nStill open: The tag in ${app.fullName} is missing.\nBy hand: Push it.`,
      )
      expect(await issueOf(at)).toMatchObject({
        status: "waiting_review",
        fixRuns: [{}],
      })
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
    const { id: findingId } = await heldIn(at)
    const shown = await card(at)
    expect(shown?.question).toBe(
      FINDING.fileQuestion({ enables: true, closes: true }),
    )
    expect(shown?.summary).toContain(title)
    expect(shown?.summary).toContain(FINDING.off(at.shared.fullName))
    expect(shown?.answers).toMatchObject([
      {
        label: FINDING.enableFile,
        act: { do: "file", findingId, enableRepoId: at.shared.id },
      },
      { label: FINDING.closeWithout },
      { act: { do: "open", url: paths.fixSetup(at.shared.id) } },
    ])
  })

  const heldIn = (at: At) =>
    test.db.fixerFinding.findFirstOrThrow({ where: { fixRunId: at.id } })
  const ctx = (at: At): ActionCtx => ({
    db: test.db,
    admin,
    orgId: at.orgId,
    now: new Date(),
  })

  describe("whose change elsewhere stayed on its run", () => {
    const TITLE = "Send the limit along"

    /** Others can read what is filed there, and the session is not sure. */
    async function unsure(titles = [TITLE], extra = NOTE) {
      const at = await setUp()
      await test.db.repo.update({
        where: { id: at.shared.id },
        data: { fixingEnabled: true, private: false },
      })
      await mergedWith(
        at,
        [
          extra,
          ...titles.map(
            (title) =>
              `${elsewhere("KAIDO-CHANGE", at.shared.fullName, title)}\nUnsure: yes`,
          ),
        ].join("\n"),
      )
      return at
    }
    const left = async (at: At) => {
      const listed = await executeAction(listUnfiledChanges, ctx(at), {})
      if (!listed.ok) throw new Error(listed.message)
      return listed.findings.map(({ title }) => title)
    }

    it("shows all of it, files it and closes the issue", async () => {
      const at = await unsure()
      const { id: findingId, held } = await heldIn(at)
      expect(held).toBe("private")
      const shown = await card(at)
      const text = `${TITLE}\n\nNeeded: both sides use it.\nChange: one line.`
      expect(shown).toMatchObject({
        question: FINDING.fileQuestion({ enables: false, closes: true }),
        quote: { label: FINDING.gets(at.shared.fullName), text },
        whyYou: { text: WHY_HELD.private },
        answers: [
          { label: FINDING.fileClose, act: { do: "file", findingId } },
          {
            label: FINDING.closeWithout,
            confirm: { text: expect.stringContaining("dropped") },
          },
        ],
      })
      const queue = await executeAction(listReviewQueue, ctx(at), {})
      expect(queue).toMatchObject({
        items: [{ unfiled: { findingId, text, fileable: true } }],
      })

      const filed = await executeAction(fileFixerFinding, ctx(at), {
        findingId,
      })
      expect(filed).toMatchObject({ ok: true, closed: true, runWaits: false })
      const issue = await issueOf(at)
      expect(issue).toMatchObject({
        status: "closed",
        closeReason: "fixed",
        verdicts: [],
      })
      expect(issue.activity.map(({ body }) => body).join("\n")).toContain(
        "The fixer filed #",
      )
      const there = await heldIn(at)
      expect(there).toMatchObject({ held: null, droppedAt: null })
      expect(
        await test.db.report.findFirstOrThrow({
          where: { issueId: there.issueId! },
        }),
      ).toMatchObject({ text })
      expect(await left(at)).toEqual([])
    })

    it("asks about the next one before it closes", async () => {
      const at = await unsure([TITLE, "Show the limit"])
      expect((await card(at))?.question).toBe(
        FINDING.fileQuestion({ enables: false, closes: false }),
      )
      const file = async () => {
        const [act] = (await card(at))!.answers
        if (act?.act?.do !== "file") throw new Error("Nothing to file")
        return executeAction(fileFixerFinding, ctx(at), {
          findingId: act.act.findingId,
        })
      }
      expect(await file()).toMatchObject({ ok: true, closed: false })
      const next = await card(at)
      expect(next?.quote?.text).toContain("Show the limit")
      expect(next?.question).toContain("close this issue")
      expect(await file()).toMatchObject({ ok: true, closed: true })
    })

    it("drops it where a person closes without it, never unsaid", async () => {
      const at = await unsure()
      const { number } = at.issue
      expect(
        await executeAction(approveSuggestion, ctx(at), { number }),
      ).toMatchObject({ ok: false, code: "CONFLICT" })
      expect((await issueOf(at)).status).toBe("waiting_review")
      const without = (await card(at))!.answers[1]!
      const { input } = callOf(without.act!)!
      expect(
        await executeAction(setVerdict, ctx(at), input as never),
      ).toMatchObject({ ok: true, status: "closed" })
      expect(await heldIn(at)).toMatchObject({
        issueId: null,
        droppedAt: expect.any(Date),
      })
      expect(await left(at)).toEqual([])
    })

    it("lists one whose issue was closed before that was asked", async () => {
      const at = await unsure()
      const { id: findingId } = await heldIn(at)
      const drop = () => executeAction(dropFixerFinding, ctx(at), { findingId })
      expect(await drop()).toMatchObject({ ok: false, code: "CONFLICT" })
      await test.db.issue.update({
        where: { id: at.issue.id },
        data: { status: "closed", closeReason: "fixed", closedAt: new Date() },
      })
      expect(await left(at)).toEqual([TITLE])
      expect(await drop()).toMatchObject({ ok: true, dropped: true })
      expect(await left(at)).toEqual([])
      // A person may still think better of it.
      expect(
        await executeAction(fileFixerFinding, ctx(at), { findingId }),
      ).toMatchObject({ ok: true, closed: false })
    })

    it("keeps the issue open where a part is left here too", async () => {
      const at = await unsure([TITLE], PARTLY)
      expect((await card(at))!.answers).toContainEqual(
        expect.objectContaining({
          label: BUTTON.closeRest,
          confirm: expect.objectContaining({
            text: expect.stringContaining(at.shared.fullName),
          }),
        }),
      )
      const { id: findingId } = await heldIn(at)
      expect(
        await executeAction(fileFixerFinding, ctx(at), { findingId }),
      ).toMatchObject({ ok: true, closed: false })
      expect((await issueOf(at)).status).toBe("waiting_review")
    })

    it("asks nobody where others cannot read it", async () => {
      const at = await setUp()
      await test.db.repo.update({
        where: { id: at.shared.id },
        data: { fixingEnabled: true },
      })
      await test.db.app.updateMany({ data: { portalEnabled: false } })
      await mergedWith(
        at,
        `${NOTE}\n${elsewhere("KAIDO-CHANGE", at.shared.fullName, TITLE)}\nUnsure: yes`,
      )
      expect((await heldIn(at)).issueId).not.toBeNull()
      expect((await issueOf(at)).status).toBe("closed")
    })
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
