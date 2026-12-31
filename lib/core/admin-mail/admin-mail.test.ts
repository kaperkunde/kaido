import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import type { MailMessage } from "@/lib/core/contracts/seams"
import { renderMail } from "@/lib/core/mail/sections"
import { mailTheme } from "@/lib/core/mail/theme"
import { overrides } from "@/lib/core/overrides"
import { paths } from "@/lib/core/urls"
import type { Db } from "@/lib/db"
import { EVENT_GROUPS } from "@/lib/strings/admin-mail"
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

import { ADMIN_EVENTS, type AdminEvent } from "./events"
import { changeMailSettings, mailSettings } from "./settings"
import { tick } from "./tick"

const MINUTE = 60_000
/** Before the usual time of the summary, in UTC. */
const START = new Date("2026-06-10T03:00:00Z")
const after = (minutes: number) => new Date(START.getTime() + minutes * MINUTE)
const at = (time: string) => new Date(`2026-06-${time}Z`)

const THEME = mailTheme(
  {
    name: "Kaido",
    logoUrl: null,
    primaryColor: "#2a56c6",
    footerLabel: null,
    footerUrl: null,
    termsUrl: null,
    privacyUrl: null,
  },
  "https://kaido.example",
)

/** What a reader without HTML gets, under the heading. */
const words = (mail: MailMessage | undefined) =>
  mail ? renderMail(mail, THEME).text.slice(mail.heading.length).trim() : ""

const rowsOf = (mail: MailMessage | undefined, title?: string) =>
  (mail?.sections ?? []).flatMap((one) =>
    "rows" in one && one.title === title ? one.rows : [],
  )

describe("mail to admins", () => {
  let test: TestDb
  let db: Db
  let mail: MailMessage[]

  beforeAll(async () => {
    test = await createTestDb()
    db = test.db
  })
  afterAll(async () => {
    resetOverrides()
    await test.close()
  })
  beforeEach(async () => {
    mail = useFakes().mail
    await db.adminMail.deleteMany()
    await db.adminMailWatch.deleteMany()
    await db.user.deleteMany()
    await db.organization.deleteMany()
  })

  const listen = (userId: string, ...turnOn: AdminEvent[]) =>
    changeMailSettings(db, userId, { daily: false, turnOn }, START)

  it("has a switch for every event", () => {
    expect(EVENT_GROUPS.flatMap(({ events }) => events).sort()).toEqual(
      [...ADMIN_EVENTS].sort(),
    )
  })

  describe("the daily summary", () => {
    it("is on and every event off until an admin chooses", async () => {
      const { id } = await makeAdmin(db)
      const settings = await mailSettings(db, id)
      expect(settings.daily).toEqual({
        on: true,
        time: "08:00",
        timezone: "UTC",
      })
      expect(settings.events.filter(({ on }) => on)).toEqual([])
    })

    it("comes once a day, with what is open and what was completed", async () => {
      const admin = await makeAdmin(db)
      const app = await makeApp(db, { name: "Shop" })
      const old = at("01T00:00:00")
      await makeIssue(db, { appId: app.id, title: "Slow cart", createdAt: old })
      await makeIssue(db, {
        appId: app.id,
        title: "Broken login",
        createdAt: old,
        status: "closed",
        closeReason: "fixed",
        closedAt: at("10T01:00:00"),
      })
      await makeIssue(db, {
        appId: app.id,
        title: "Fixed long ago",
        createdAt: old,
        status: "closed",
        closeReason: "fixed",
        closedAt: at("02T00:00:00"),
      })
      await tick(db, at("10T07:59:00"))
      expect(mail).toHaveLength(0)
      await tick(db, at("10T08:00:00"))
      await tick(db, at("10T08:01:00"))
      expect(mail).toHaveLength(1)
      expect(mail[0]!.to).toBe(admin.email)
      expect(mail[0]!.subject).toBe("Kaido today: 1 completed")
      expect(mail[0]!.preheader).toBe("Shop #2 Broken login")
      expect(words(mail[0])).toContain("Since Tuesday 9 June at 08:00.")
      expect(rowsOf(mail[0], "Completed")).toEqual([
        {
          text: "Shop #2 Broken login",
          detail: "fixed · 7 hours ago",
          url: expect.stringMatching(/\/issues\/2$/),
        },
      ])
      expect(words(mail[0])).toContain("Open issues: 1\nTriage: 1")
      expect(words(mail[0])).not.toContain("Fixed long ago")
      expect(mail[0]!.links?.[0]?.url).toContain("/settings/notifications")

      // The next one starts where this one ended.
      await tick(db, at("11T08:00:00"))
      expect(mail).toHaveLength(2)
      expect(mail[1]!.subject).toBe("Kaido today")
      expect(rowsOf(mail[1], "Completed")).toEqual([])
    })

    it("says what needs a person, and is about every organization", async () => {
      await makeAdmin(db)
      const orgs = [
        await makeOrg(db, { name: "Acme", slug: "acme" }),
        await makeOrg(db, { name: "Beta", slug: "beta" }),
        await makeOrg(db, { name: "Empty" }),
      ]
      for (const { id: orgId } of orgs.slice(0, 2)) {
        const app = await makeApp(db, { orgId, name: "Shop" })
        await makeIssue(db, {
          appId: app.id,
          title: "Which one?",
          appUndecided: true,
        })
      }
      await tick(db, at("10T08:00:00"))
      expect(mail).toHaveLength(1)
      const text = words(mail[0])
      expect(text).toMatch(/== Acme ==[\s\S]*== Beta ==/)
      expect(text).not.toContain("Empty")
      expect(mail[0]!.subject).toMatch(/^Kaido today: 2 need you/)
      expect(rowsOf(mail[0], "Need you")).toMatchObject(
        ["acme", "beta"].map((slug) => ({
          text: "Shop #1 Which one?",
          detail: expect.stringMatching(/^app/),
          url: expect.stringContaining(
            `/api/open?org=${slug}&to=%2Fissues%2F1`,
          ),
        })),
      )
    })

    it("lists failed fixes and merged pull requests, each with its link", async () => {
      await makeAdmin(db)
      const app = await makeApp(db, { name: "Shop" })
      const repo = await makeRepo(db, {
        appId: app.id,
        fullName: "acme/web",
      })
      const issue = await makeIssue(db, { appId: app.id, title: "Slow cart" })
      const run = { issueId: issue.id, repoId: repo.id }
      const time = at("10T07:00:00")
      const failed = await makeFixRun(db, {
        ...run,
        state: "failed",
        finishedAt: time,
      })
      await makeFixRun(db, {
        ...run,
        state: "merged",
        prNumber: 7,
        updatedAt: time,
      })
      await tick(db, at("10T08:00:00"))
      expect(rowsOf(mail[0], "Fixes that failed")).toEqual([
        {
          text: "Shop #1 Slow cart",
          detail: "1 hour ago",
          url: expect.stringContaining(paths.fixRun(failed.id)),
        },
      ])
      expect(rowsOf(mail[0], "Pull requests merged")).toEqual([
        {
          text: "web PR 7",
          detail: "1 hour ago",
          url: expect.stringContaining(paths.pull(repo.id, 7)),
        },
      ])
    })

    it("counts what does not fit, with a link to all of it", async () => {
      await makeAdmin(db)
      const app = await makeApp(db)
      for (let i = 0; i < 12; i++) {
        await makeIssue(db, { appId: app.id, createdAt: at("10T01:00:00") })
      }
      await tick(db, at("10T08:00:00"))
      const rows = rowsOf(mail[0], "New issues")
      expect(rows).toHaveLength(11)
      expect(rows.at(-1)).toEqual({
        text: "And 2 more.",
        url: expect.stringMatching(/\/issues$/),
      })
    })

    it("does not come without anything to tell", async () => {
      await makeAdmin(db)
      await makeApp(db)
      await tick(db, at("10T08:00:00"))
      expect(mail).toHaveLength(0)
    })

    it("follows each admin's own time and zone, or is off", async () => {
      const [early, off] = [await makeAdmin(db), await makeAdmin(db)]
      await makeIssue(db)
      const time = { time: "07:30", timezone: "Europe/Amsterdam" }
      await changeMailSettings(db, early.id, time, START)
      await changeMailSettings(db, off.id, { daily: false }, START)
      await tick(db, at("10T05:29:00"))
      expect(mail).toHaveLength(0)
      await tick(db, at("10T05:30:00"))
      await tick(db, at("10T08:00:00"))
      expect(mail.map(({ to }) => to)).toEqual([early.email])
    })

    it("is tried again when the mail server does not take it", async () => {
      const { id } = await makeAdmin(db)
      await makeIssue(db)
      const works = overrides.mail
      overrides.mail = () => Promise.reject(new Error("down"))
      await tick(db, at("10T08:00:00"))
      expect((await mailSettings(db, id)).lastFailed).toBe(true)
      overrides.mail = works
      await tick(db, at("10T08:00:30"))
      expect(mail).toHaveLength(0)
      await tick(db, at("10T08:01:00"))
      expect(mail).toHaveLength(1)
      expect((await mailSettings(db, id)).lastFailed).toBe(false)
    })
  })

  describe("an event", () => {
    it("is mailed once, and only to who turned it on", async () => {
      const [admin, other] = [await makeAdmin(db), await makeAdmin(db)]
      await listen(admin.id, "issue_new")
      await listen(other.id, "issue_fixed")
      const app = await makeApp(db, { name: "Shop" })
      const made = { appId: app.id, title: "Broken cart" }
      await makeIssue(db, { ...made, createdAt: after(1) })
      await tick(db, after(1))
      await tick(db, after(2))
      expect(mail).toMatchObject([
        { to: admin.email, subject: "New issue: Shop #1 Broken cart" },
      ])
      expect(mail[0]!.cta?.url).toMatch(/\/issues\/1$/)
    })

    it("from before it was turned on is not told", async () => {
      const admin = await makeAdmin(db)
      await makeIssue(db, { createdAt: after(-10) })
      await listen(admin.id, "issue_new")
      await tick(db, after(1))
      expect(mail).toHaveLength(0)
    })

    it("comes in one mail with the others of that minute", async () => {
      const admin = await makeAdmin(db)
      await listen(admin.id, "issue_new")
      const app = await makeApp(db)
      for (let i = 0; i < 30; i++) {
        await makeIssue(db, { appId: app.id, createdAt: after(1) })
      }
      await tick(db, after(1))
      expect(mail).toHaveLength(1)
      expect(mail[0]!.subject).toBe("30 updates from Kaido")
      expect(words(mail[0])).toContain("And 5 more.")
      expect(rowsOf(mail[0])[0]).toMatchObject({
        detail: "New issue",
        url: expect.stringMatching(/\/issues\/\d+$/),
      })
    })

    it("does not give away a confidential issue's title", async () => {
      const admin = await makeAdmin(db)
      await listen(admin.id, "issue_new")
      await makeIssue(db, {
        title: "Secret hole",
        confidential: true,
        createdAt: after(1),
      })
      await tick(db, after(1))
      expect(mail).toHaveLength(1)
      expect(JSON.stringify(mail)).not.toContain("Secret hole")
      expect(mail[0]!.subject).toContain("Confidential issue")
    })

    describe("about the pull request of a confidential issue", () => {
      const TITLE = "Mend the hole"

      async function open(confidential: boolean, byBranch = false) {
        const admin = await makeAdmin(db)
        const app = await makeApp(db)
        const { orgId } = app
        const repo = await makeRepo(db, { orgId, fullName: "acme/web" })
        const issue = await makeIssue(db, {
          appId: app.id,
          confidential,
          createdAt: after(-60),
          status: "closed",
          closeReason: "fixed",
          closedAt: after(-30),
        })
        await makeFixRun(db, {
          issueId: issue.id,
          repoId: repo.id,
          state: "cancelled",
          branch: "topic",
          prNumber: byBranch ? null : 8,
        })
        const pull = {
          title: TITLE,
          author: "someone",
          isBot: false,
          draft: false,
          base: "main",
          head: "topic",
          ownBranch: true,
          labels: [],
          checks: "failed",
          conflicts: false,
          createdAt: after(1).toISOString(),
        }
        await db.pullRequestSnapshot.create({
          data: {
            repoId: repo.id,
            items: [
              { ...pull, number: 8 },
              // The same name in a fork is another branch.
              { ...pull, number: 9, title: "Add a page", ownBranch: false },
            ],
          },
        })
        return { admin, issue }
      }

      it.each([
        ["its number", false],
        ["its branch", true],
      ])("leaves its title out, known by %s", async (_, byBranch) => {
        const { admin } = await open(true, byBranch)
        await listen(admin.id, "pull_opened")
        await tick(db, after(1))
        expect(mail).toHaveLength(1)
        expect(JSON.stringify(mail)).not.toContain(TITLE)
        expect(words(mail[0])).toContain("web PR 8 Confidential issue")
        expect(words(mail[0])).toContain("web PR 9 Add a page")
      })

      it("leaves it out of the daily summary", async () => {
        await open(true)
        await tick(db, at("10T08:00:00"))
        expect(mail).toHaveLength(1)
        expect(words(mail[0])).toContain("web PR 8 Confidential issue")
        expect(JSON.stringify(mail)).not.toContain(TITLE)
        expect(words(mail[0])).toContain("web PR 9 Add a page")
      })

      it("goes by what the issue is when the mail is sent", async () => {
        const { admin, issue } = await open(false)
        await listen(admin.id, "pull_opened")
        const works = overrides.mail
        overrides.mail = () => Promise.reject(new Error("down"))
        await tick(db, after(1))
        overrides.mail = works
        await db.issue.update({
          where: { id: issue.id },
          data: { confidential: true },
        })
        await tick(db, after(5))
        expect(mail).toHaveLength(1)
        expect(JSON.stringify(mail)).not.toContain(TITLE)
      })

      it.each([
        ["its title", { title: `${TITLE}, Kaido issue 7` }],
        ["its branch", { head: "ana/kaido-7-mend" }],
        ["the issue at the forge", { title: `${TITLE} (#31)` }],
      ])("knows one that a person made by %s", async (_, names) => {
        const { admin, issue } = await open(true)
        const { repoId } = await db.fixRun.findFirstOrThrow({
          where: { issueId: issue.id },
        })
        await db.issue.update({
          where: { id: issue.id },
          data: { number: 7, forgeRepoId: repoId, forgeNumber: 31 },
        })
        const { items } = await db.pullRequestSnapshot.findUniqueOrThrow({
          where: { repoId },
        })
        const [pull] = items as object[]
        const by = { ...pull, number: 10, head: "mine", ...names }
        const other = {
          ...pull,
          number: 11,
          head: "kaido-71",
          title: "Update kaido to 7.1 (#310)",
        }
        await db.pullRequestSnapshot.update({
          where: { repoId },
          data: { items: [by, other] },
        })
        await listen(admin.id, "pull_opened")
        await tick(db, after(1))
        expect(JSON.stringify(mail)).not.toContain(TITLE)
        expect(words(mail[0])).toContain("web PR 10 Confidential issue")
        expect(words(mail[0])).toContain("Update kaido to 7.1 (#310)")
      })

      it("has the title of any other", async () => {
        const { admin } = await open(false)
        await listen(admin.id, "pull_opened")
        await tick(db, after(1))
        expect(words(mail[0])).toContain(`web PR 8 ${TITLE}`)
      })
    })

    it("links to its own organization where there are several", async () => {
      const admin = await makeAdmin(db)
      await listen(admin.id, "issue_new")
      await makeOrg(db)
      const org = await makeOrg(db, { slug: "beta", name: "Beta" })
      const app = await makeApp(db, { orgId: org.id })
      await makeIssue(db, { appId: app.id, createdAt: after(1) })
      await tick(db, after(1))
      expect(mail[0]!.cta?.url).toContain("/api/open?org=beta&to=%2Fissues%2F1")
      expect(words(mail[0])).toMatch(/^Beta: /)
    })

    it("that is turned off is not sent any more", async () => {
      const admin = await makeAdmin(db)
      await listen(admin.id, "issue_new")
      await makeIssue(db, { createdAt: after(1) })
      const works = overrides.mail
      overrides.mail = () => Promise.reject(new Error("down"))
      await tick(db, after(1))
      overrides.mail = works
      const off = { turnOff: ["issue_new" as const] }
      await changeMailSettings(db, admin.id, off, after(2))
      await tick(db, after(5))
      expect(mail).toHaveLength(0)
    })

    it("that something needs you is told when it begins to", async () => {
      const admin = await makeAdmin(db)
      await listen(admin.id, "issue_needs_you")
      const app = await makeApp(db)
      const asks = { appId: app.id, appUndecided: true }
      await makeIssue(db, asks)
      // What asked already is on the list, and no news.
      await tick(db, after(1))
      expect(mail).toHaveLength(0)
      const next = await makeIssue(db, asks)
      await tick(db, after(2))
      await tick(db, after(3))
      expect(mail).toHaveLength(1)
      expect(mail[0]!.subject).toMatch(/^An issue needs you: .+ #2 /)
      // Answered, and asked again.
      const undecided = (appUndecided: boolean) =>
        db.issue.update({ where: { id: next.id }, data: { appUndecided } })
      await undecided(false)
      await tick(db, after(4))
      await undecided(true)
      await tick(db, after(5))
      expect(mail).toHaveLength(2)
    })

    it("which tool a fixer wants to use, and what for", async () => {
      const admin = await makeAdmin(db)
      const app = await makeApp(db)
      const repo = await makeRepo(db, { orgId: app.orgId })
      await listen(admin.id, "issue_needs_you")
      await tick(db, after(1))
      for (const confidential of [false, true]) {
        const { id } = await makeIssue(db, {
          appId: app.id,
          status: "fix_running",
          confidential,
        })
        const run = await makeFixRun(db, {
          issueId: id,
          repoId: repo.id,
          state: "queued",
          waitingForTools: true,
        })
        await db.toolCall.create({
          data: {
            orgId: app.orgId,
            fixRunId: run.id,
            tool: "docs/find",
            tier: "read",
            args: "{}",
            does: "look up the limit",
            why: "It is not in the code.",
          },
        })
      }
      await tick(db, after(2))
      const asks = "May the fixer use docs/find to “look up the limit”?"
      const lines = rowsOf(mail[0]).map(({ text }) => text)
      expect(lines).toHaveLength(2)
      expect(lines[0]).toContain(`(${asks})`)
      expect(lines[1]).toMatch(/Confidential issue \(tool\)$/)

      await changeMailSettings(db, admin.id, { daily: true }, START)
      await tick(db, at("10T08:00:00"))
      const details = rowsOf(mail[1], "Need you").map(({ detail }) => detail)
      expect(details.filter((one) => one?.includes(asks))).toHaveLength(1)
      expect(details.filter((one) => one?.startsWith("tool"))).toHaveLength(1)
    })

    it("is found for each kind", async () => {
      const admin = await makeAdmin(db, { createdAt: after(-60) })
      const kinds = ADMIN_EVENTS.filter((event) => !event.endsWith("needs_you"))
      await listen(admin.id, ...kinds)
      // So that what stops the fixer is new afterwards.
      await tick(db, START)
      const now = after(1)
      const app = await makeApp(db)
      const { orgId } = app
      const repo = await makeRepo(db, { orgId })
      const issue = (data: Parameters<typeof makeIssue>[1]) =>
        makeIssue(db, { appId: app.id, createdAt: after(-60), ...data })
      const closed = { status: "closed" as const, closedAt: now }

      const fresh = await issue({ createdAt: now })
      await issue({ createdAt: now, outage: true })
      await issue({ createdAt: now, mainBranch: true })
      await issue({ status: "open", openedAt: now })
      await issue({ ...closed, closeReason: "fixed" })
      await issue({ ...closed, closeReason: "fixed", mainBranch: true })
      await issue({ ...closed, closeReason: "recovered", outage: true })
      await issue({ ...closed, closeReason: "wont_fix" })
      const report = await makeReport(db, {
        issueId: fresh.id,
        kind: "reply",
        createdAt: now,
      })
      await db.reporter.update({
        where: { id: report.reporterId },
        data: { flaggedAt: now },
      })
      await db.verdict.create({
        data: { issueId: fresh.id, source: "ai", kind: "hold", createdAt: now },
      })
      await db.message.create({
        data: {
          orgId,
          issueId: fresh.id,
          from: "fixer",
          body: "Done",
          createdAt: now,
        },
      })
      const run = { issueId: fresh.id, repoId: repo.id }
      await makeFixRun(db, { ...run, state: "failed", finishedAt: now })
      await makeFixRun(db, { ...run, state: "session_running", startedAt: now })
      await makeFixRun(db, {
        ...run,
        state: "merged",
        prNumber: 7,
        updatedAt: now,
      })
      await db.pullRun.create({
        data: {
          orgId,
          repoId: repo.id,
          // The same one: told once.
          prNumber: 7,
          title: "Mend the cart",
          headRef: "fix",
          baseRef: "main",
          trigger: "button",
          startSha: "a",
          headSha: "a",
          state: "merged",
          finishedAt: now,
        },
      })
      await db.pullRequestSnapshot.create({
        data: {
          repoId: repo.id,
          items: [
            {
              number: 8,
              title: "Add a page",
              author: "someone",
              isBot: false,
              draft: false,
              base: "main",
              head: "page",
              ownBranch: true,
              labels: [],
              checks: "passed",
              conflicts: false,
              createdAt: now.toISOString(),
            },
          ],
        },
      })
      await db.reviewRun.create({
        data: { orgId, trigger: "manual", issuesReviewed: 2, finishedAt: now },
      })
      await db.fixerConnection.create({
        data: { id: "install", pausedAt: now, pausedBy: "Somebody" },
      })
      await makeAdmin(db, { createdAt: now })

      await tick(db, now)
      const rows = await db.adminMail.findMany({ where: { userId: admin.id } })
      expect(rows.map(({ event }) => event).sort()).toEqual([...kinds].sort())
      await tick(db, after(2))
      expect(await db.adminMail.count({ where: { userId: admin.id } })).toBe(
        kinds.length,
      )
      await db.fixerConnection.deleteMany()
    })
  })
})
