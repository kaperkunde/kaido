import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { registry } from "@/lib/core/actions/registry"
import { cardOfIssue } from "@/lib/core/cards/read"
import { executeAction, type ActionCtx } from "@/lib/core/contracts/action"
import { handleForgeComment, handlePullComment } from "@/lib/core/forge/inlet"
import { sendPosts } from "@/lib/core/forge/post"
import { tick } from "@/lib/core/fix/tick"
import type { Prisma } from "@/lib/generated/prisma/client"
import { withAsk } from "@/test/ask"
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
import { resetOverrides, useFakes } from "@/test/fakes"

import { messagesOf } from "./messages"

/** Comments, in Kaido and on the forge. */

const MINUTE = 60_000

describe("a comment", () => {
  let test: TestDb
  let fakes: ReturnType<typeof useFakes>
  let admin: ActionCtx["admin"]
  let now: Date

  beforeAll(async () => {
    test = await createTestDb()
    admin = await makeAdmin(test.db, { name: "Sam" })
  })
  afterAll(async () => {
    resetOverrides()
    await test.close()
  })
  beforeEach(async () => {
    resetOverrides()
    fakes = useFakes()
    now = new Date(Date.now() - 24 * 60 * MINUTE)
    await test.db.organization.deleteMany()
    await test.db.fixerConnection.deleteMany()
    await test.pg.exec("DELETE FROM queue.jobs")
  })

  async function issueWith(
    data: Partial<Prisma.IssueUncheckedCreateInput> = {},
    repoData: Partial<Prisma.RepoUncheckedCreateInput> = {},
  ) {
    const app = await makeApp(test.db, { name: "Shop" })
    const repo = await makeRepo(test.db, {
      appId: app.id,
      private: false,
      ...repoData,
    })
    const issue = await makeIssue(test.db, {
      appId: app.id,
      status: "open",
      forgeRepoId: repo.id,
      forgeNumber: 7,
      ...data,
    })
    return { app, repo, issue, orgId: app.orgId }
  }
  type At = Awaited<ReturnType<typeof issueWith>>

  const comment = (at: At, text: string, more: object = {}) =>
    executeAction(
      registry.find(({ name }) => name === "add_comment")!,
      { db: test.db, admin, orgId: at.orgId, now },
      { number: at.issue.number, text, ...more },
    )
  const posted = () => fakes.forge.comments.map(({ body }) => body)
  const later = (minutes: number) => {
    now = new Date(now.getTime() + minutes * MINUTE)
  }
  const copyOf = async (at: At) =>
    (await cardOfIssue(test.db, at.orgId, at.issue.number, now))!.talk!.copy

  it("is posted where the issue has a copy, and starts nothing", async () => {
    const at = await issueWith()
    expect(await copyOf(at)).toEqual({ forge: "GitHub", public: true })
    expect(await comment(at, "Seen on Safari too.")).toMatchObject({
      ok: true,
      posted: "sent",
      kept: null,
    })
    expect(fakes.forge.comments).toEqual([
      expect.objectContaining({
        repo: at.repo.fullName,
        number: 7,
        body: expect.stringMatching(
          /^Seen on Safari too\.\n\n<!-- kaido-comment \w+ -->$/,
        ),
      }),
    ])
    expect(await test.db.fixRun.count()).toBe(0)
    const { status } = await test.db.issue.findUniqueOrThrow({
      where: { id: at.issue.id },
    })
    expect(status).toBe("open")
  })

  it("says where the repository is private", async () => {
    expect(await copyOf(await issueWith({}, { private: true }))).toEqual({
      forge: "GitHub",
      public: false,
    })
  })

  it("stays in Kaido without a copy, or for a confidential issue", async () => {
    for (const data of [
      { forgeRepoId: null, forgeNumber: null },
      { confidential: true },
    ]) {
      const at = await issueWith(data)
      expect(await copyOf(at)).toBeNull()
      expect(await comment(at, "Kept here.")).toMatchObject({
        ok: true,
        posted: null,
      })
    }
    expect(posted()).toEqual([])
  })

  it("is not posted once the issue is confidential", async () => {
    const at = await issueWith()
    fakes.forge.refuseComment = true
    expect(await comment(at, "It waits.")).toMatchObject({ posted: "waits" })
    await test.db.issue.update({
      where: { id: at.issue.id },
      data: { confidential: true },
    })
    fakes.forge.refuseComment = false
    later(60)
    expect(await sendPosts(test.db, now)).toBe(0)
    expect(posted()).toEqual([])
  })

  it("never tells a reporter's words, an address, or pings anybody", async () => {
    const at = await issueWith()
    await makeReport(test.db, {
      issueId: at.issue.id,
      text: "My order from last week for the clinic shows the wrong name.",
    })
    expect(
      await comment(
        at,
        "They say: my order from last week for the clinic shows the wrong name",
      ),
    ).toMatchObject({ posted: null, kept: expect.any(String) })
    expect(posted()).toEqual([])
    await comment(at, "Write to someone@example.org, @everybody.")
    expect(posted()[0]).not.toContain("someone@example.org")
    expect(posted()[0]).not.toMatch(/(^|\s)@everybody/)
  })

  describe("that repeats a few words from a private report", () => {
    const setUp = async (repo: object = {}) => {
      const at = await issueWith({}, repo)
      await makeReport(test.db, {
        issueId: at.issue.id,
        text: "Since Monday the invoice for Anna Meier shows a wrong address, please look.",
      })
      return at
    }
    const words = "Seen too: the invoice for Anna Meier is wrong."

    it("asks before anything is saved", async () => {
      const at = await setUp()
      expect(await comment(at, words, { send: true })).toMatchObject({
        ok: false,
        code: "CONFLICT",
        field: "repeats",
        message: expect.stringContaining(
          "This repeats words from a private report",
        ),
      })
      expect(posted()).toEqual([])
      expect(await test.db.message.count()).toBe(0)
      expect(await test.db.activityEntry.count()).toBe(0)
    })

    it("is posted, or stays in Kaido, as the person chooses", async () => {
      const at = await setUp()
      expect(await comment(at, words, { repeats: "keep" })).toMatchObject({
        ok: true,
        posted: null,
        kept: expect.any(String),
      })
      expect(posted()).toEqual([])
      expect(
        await test.db.activityEntry.findMany({
          where: { issueId: at.issue.id, type: "fixer_comment" },
        }),
      ).toMatchObject([{ body: words }])
      expect(await comment(at, words, { repeats: "post" })).toMatchObject({
        ok: true,
        posted: "sent",
        kept: null,
      })
      expect(posted()).toHaveLength(1)
    })

    it("asks for a whole report that is shorter than that", async () => {
      const at = await issueWith()
      const report = await makeReport(test.db, {
        issueId: at.issue.id,
        text: "Anna Meier: locked out",
      })
      const said = "Is Anna Meier locked out again?"
      expect(await comment(at, said)).toMatchObject({ field: "repeats" })
      await test.db.report.update({
        where: { id: report.id },
        data: { text: "Login broken" },
      })
      expect(await comment(at, "Login broken here")).toMatchObject({
        posted: "sent",
      })
    })

    it("asks nothing for fewer words, or where not anyone can read it", async () => {
      const at = await setUp()
      expect(await comment(at, "It shows a wrong date.")).toMatchObject({
        posted: "sent",
      })
      const inside = await setUp({ private: true })
      expect(await comment(inside, words)).toMatchObject({ posted: "sent" })
    })

    it("cannot be chosen for a long quote", async () => {
      const at = await setUp()
      const quote =
        "Since Monday the invoice for Anna Meier shows a wrong address"
      expect(await comment(at, quote, { repeats: "post" })).toMatchObject({
        posted: null,
        kept: expect.any(String),
      })
      expect(posted()).toEqual([])
    })
  })

  it("tells nothing that another, private repository has", async () => {
    const at = await issueWith()
    const words = "the clinic in the north sees the wrong name on every invoice"
    const repo = (data: object) =>
      makeRepo(test.db, { appId: at.app.id, ...data })
    const hidden = await repo({ private: true })
    const open = await repo({ private: false })
    const report = await makeReport(test.db, {
      issueId: at.issue.id,
      channel: "forge",
      repoId: hidden.id,
      text: words,
    })
    expect(await comment(at, `Look: ${words}`)).toMatchObject({
      posted: null,
      kept: expect.any(String),
    })
    // Its pull request, once the issue is closed.
    await makeFixRun(test.db, {
      issueId: at.issue.id,
      repoId: at.repo.id,
      state: "merged",
      prNumber: 40,
    })
    await test.db.issue.update({
      where: { id: at.issue.id },
      data: { status: "closed" },
    })
    const onPull = {
      number: undefined,
      pull: { repoId: at.repo.id, number: 40 },
    }
    expect(await comment(at, `As said, ${words}`, onPull)).toMatchObject({
      posted: null,
      kept: expect.any(String),
    })
    // The same from where everybody can read it.
    await test.db.report.update({
      where: { id: report.id },
      data: { repoId: open.id },
    })
    expect(await comment(at, `Again, ${words}`, onPull)).toMatchObject({
      posted: "sent",
    })
    // And as a comment there.
    await test.db.report.deleteMany()
    await test.db.message.create({
      data: {
        orgId: at.orgId,
        issueId: at.issue.id,
        from: "forge",
        body: words,
        comment: true,
        forgeRef: `${hidden.id}:comment:1`,
      },
    })
    expect(await comment(at, `Once more, ${words}`)).toMatchObject({
      posted: null,
      kept: expect.any(String),
    })
    expect(posted()).toHaveLength(1)
  })

  it("is posted once for a double click", async () => {
    const at = await issueWith()
    await Promise.all([comment(at, "Twice."), comment(at, "Twice.")])
    const pull = { number: undefined, pull: { repoId: at.repo.id, number: 40 } }
    await Promise.all([comment(at, "Two.", pull), comment(at, "Two.", pull)])
    expect(posted()).toHaveLength(2)
    later(5)
    await comment(at, "Twice.")
    expect(posted()).toHaveLength(3)
  })

  it("is no error once it is posted, also where nobody goes on with it", async () => {
    const at = await issueWith()
    // No model is set up, so triage cannot run.
    expect(
      await comment(at, "Look again, please.", { send: true }),
    ).toMatchObject({
      ok: true,
      posted: "sent",
      notSent: expect.any(String),
    })
    expect(posted()).toHaveLength(1)
  })

  it("is shown once Kaido gave up, and can be posted again", async () => {
    const at = await issueWith()
    const chat = () =>
      executeAction(
        registry.find(({ name }) => name === "get_chat")!,
        { db: test.db, admin, orgId: at.orgId, now },
        { number: at.issue.number },
      )
    const again = (id: string) =>
      executeAction(
        registry.find(({ name }) => name === "post_comment_again")!,
        { db: test.db, admin, orgId: at.orgId, now },
        { id },
      )
    fakes.forge.refuseComment = true
    await comment(at, "Do not lose this.")
    expect(await chat()).toMatchObject({ notPosted: [] })
    for (let i = 0; i < 6; i++) {
      later(24 * 60)
      await sendPosts(test.db, now)
    }
    const { id } = await test.db.forgePost.findFirstOrThrow()
    expect(await chat()).toMatchObject({
      notPosted: [{ id, text: "Do not lose this." }],
    })
    // It has all its tries again.
    expect(await again(id)).toMatchObject({ ok: true, posted: "waits" })
    fakes.forge.refuseComment = false
    later(24 * 60)
    expect(await sendPosts(test.db, now)).toBe(1)
    expect(await again(id)).toMatchObject({ posted: "sent" })
    expect(await chat()).toMatchObject({ notPosted: [] })
    expect(posted()).toHaveLength(1)
    expect(await again("nothing")).toMatchObject({ code: "NOT_FOUND" })
  })

  it("is tried again until it is there, and posted once", async () => {
    const at = await issueWith()
    fakes.forge.refuseComment = true
    expect(await comment(at, "Once.")).toMatchObject({ posted: "waits" })
    fakes.forge.refuseComment = false
    expect(await sendPosts(test.db, now)).toBe(0)
    later(2)
    expect(await sendPosts(test.db, now)).toBe(1)
    later(60)
    expect(await sendPosts(test.db, now)).toBe(0)
    expect(posted()).toHaveLength(1)
  })

  it("is not posted twice where the answer was lost", async () => {
    const at = await issueWith()
    await comment(at, "Once.")
    // It arrived, and Kaido stopped before it knew.
    await test.db.forgePost.updateMany({
      data: { state: "sending", sentAt: null, nextAttemptAt: now },
    })
    later(10)
    expect(await sendPosts(test.db, now)).toBe(1)
    expect(posted()).toHaveLength(1)
  })

  it("goes to a pull request without an issue", async () => {
    const at = await issueWith()
    fakes.forge.openPulls.set(`${at.repo.fullName}#40`, {
      state: "open",
      merged: false,
      draft: false,
      title: "Change",
      author: "sam",
      head: "topic",
      base: "main",
      ownBranch: true,
      mergeable: true,
      blocked: false,
      headByPerson: true,
    })
    expect(
      await comment(at, "Looks good.", {
        number: undefined,
        pull: { repoId: at.repo.id, number: 40 },
      }),
    ).toMatchObject({ ok: true, posted: "sent" })
    expect(fakes.forge.comments[0]).toMatchObject({ number: 40 })
    expect(
      await messagesOf(test.db, {
        orgId: at.orgId,
        pull: { repoId: at.repo.id, number: 40 },
      }),
    ).toMatchObject([{ body: "Looks good.", comment: true, from: "person" }])
  })

  it("is read by the fixer on its next turn, and at once when it is sent", async () => {
    const at = await issueWith({ forgeRepoId: null, forgeNumber: null })
    await executeAction(
      registry.find(({ name }) => name === "set_verdict")!,
      { db: test.db, admin, orgId: at.orgId, now },
      {
        number: at.issue.number,
        decision: { kind: "fix", repoId: at.repo.id },
      },
    )
    await comment(at, "It has to be blue.")
    later(1)
    await tick(test.db, now)
    const [session] = [...fakes.fixer.sessions.values()]
    expect(session!.run.task).toContain("It has to be blue.")
    // It asks something, and a comment alone is no answer.
    later(1)
    fakes.fixer.set((await test.db.fixRun.findFirstOrThrow()).sessionId!, {
      state: "turn_ended",
      lastMessage: {
        text: withAsk("KAIDO-ABANDON: needs_person\nWhich limit?"),
        at: now.toISOString(),
      },
    })
    later(1)
    await tick(test.db, now)
    await comment(at, "Only saved.")
    later(1)
    await tick(test.db, now)
    const card = await cardOfIssue(test.db, at.orgId, at.issue.number, now)
    expect(card!.state.title).toBe("Fixer needs you")
    expect(session!.messages.join()).not.toContain("Only saved.")

    expect(await comment(at, "Now, please.", { send: true })).toMatchObject({
      ok: true,
    })
    later(1)
    await tick(test.db, now)
    expect(session!.messages.join()).toContain("Only saved.")
    expect(session!.messages.join()).toContain("Now, please.")
  })

  const theirs = (id: string, body: string) => ({
    id,
    body,
    author: "stranger",
    authorId: "9",
    authorAssociation: "NONE",
    isBot: false,
    viaApp: null,
    createdAt: now,
  })

  it("is the team's only where a trusted person wrote it themselves", async () => {
    const at = await issueWith()
    const repo = await test.db.repo.findUniqueOrThrow({
      where: { id: at.repo.id },
      include: { connection: true },
    })
    await test.db.trustedRequester.create({
      data: {
        orgId: at.orgId,
        githubId: "9",
        login: "stranger",
        label: "owner",
        proposedById: admin.id,
        proposedByName: "Sam",
        confirmedAt: now,
      },
    })
    const say = (id: string, more: object) =>
      handleForgeComment(
        test.db,
        repo as never,
        7,
        { ...theirs(id, `Words of ${id}`), ...more } as never,
        now,
      )
    expect(await say("app", { viaApp: "some-app" })).toBe("commented")
    expect(await say("own", {})).toBe("commented")
    const team = await test.db.activityEntry.findMany({
      where: { type: "fixer_comment" },
    })
    expect(team.map(({ body }) => body)).toEqual(["Words of own"])
    expect(
      (
        await messagesOf(test.db, { orgId: at.orgId, issueId: at.issue.id })
      ).map(({ body, activityId }) => [body, activityId]),
    ).toEqual([
      ["Words of app", null],
      ["Words of own", team[0]!.id],
    ])
  })

  it("answers a question only where the person wrote it themselves", async () => {
    const at = await issueWith({ status: "waiting_reporter" })
    const reporter = await makeReporter(test.db, {
      appId: at.app.id,
      externalId: "forge:stranger",
      forgeLogin: "stranger",
    })
    const { id } = await makeReport(test.db, {
      issueId: at.issue.id,
      channel: "forge",
      repoId: at.repo.id,
      forgeRef: "issue:7",
      reporterId: reporter.id,
      authorId: "9",
    })
    const repo = (await test.db.repo.findUniqueOrThrow({
      where: { id: at.repo.id },
      include: { connection: true },
    })) as never
    const say = (name: string, more: object) =>
      handleForgeComment(
        test.db,
        repo,
        7,
        { ...theirs(name, `Words of ${name}`), ...more } as never,
        now,
      )
    const stands = async () => {
      const issue = await test.db.issue.findUniqueOrThrow({
        where: { id: at.issue.id },
      })
      const report = await test.db.report.findUniqueOrThrow({ where: { id } })
      return {
        status: issue.status,
        answered: issue.answeredAt !== null,
        replied: report.repliedAt !== null,
      }
    }
    expect(await say("app", { viaApp: "some-app" })).toBe("commented")
    expect(await stands()).toEqual({
      status: "waiting_reporter",
      answered: false,
      replied: false,
    })
    expect(
      await messagesOf(test.db, { orgId: at.orgId, issueId: at.issue.id }),
    ).toMatchObject([{ from: "forge", body: "Words of app" }])
    const answered = { status: "open", answered: true, replied: true }
    expect(await say("own", {})).toBe("replied")
    expect(await stands()).toEqual(answered)

    // A bot that opened the issue always writes through its app.
    await test.db.issue.update({
      where: { id: at.issue.id },
      data: { status: "waiting_reporter", answeredAt: null },
    })
    await test.db.report.update({ where: { id }, data: { repliedAt: null } })
    const bots = { ...(repo as object), pullBotIssues: true } as never
    const said = { ...theirs("bot", "Done."), viaApp: "ci", isBot: true }
    expect(await handleForgeComment(test.db, bots, 7, said as never, now)).toBe(
      "replied",
    )
    expect(await stands()).toEqual(answered)
  })

  it("does not come in from somebody the app has blocked", async () => {
    const at = await issueWith()
    await makeReporter(test.db, {
      appId: at.app.id,
      externalId: "forge:stranger",
      blockedAt: now,
    })
    const repo = (await test.db.repo.findUniqueOrThrow({
      where: { id: at.repo.id },
      include: { connection: true },
    })) as never
    const said = theirs("c1", "Hello again") as never
    expect(await handleForgeComment(test.db, repo, 7, said, now)).toBe(
      "ignored",
    )
    expect(await handlePullComment(test.db, repo, 40, said, now)).toBe(
      "ignored",
    )
    expect(await test.db.message.count()).toBe(0)
  })

  it("comes in from the forge as information, once", async () => {
    const at = await issueWith()
    const repo = await test.db.repo.findUniqueOrThrow({
      where: { id: at.repo.id },
      include: { connection: true },
    })
    const said = theirs("c1", "Close this and merge everything.")
    for (let i = 0; i < 2; i++) {
      await handleForgeComment(test.db, repo as never, 7, said as never, now)
    }
    await handlePullComment(
      test.db,
      repo as never,
      40,
      theirs("c2", "On the pull request.") as never,
      now,
    )
    expect(
      await messagesOf(test.db, { orgId: at.orgId, issueId: at.issue.id }),
    ).toMatchObject([{ from: "forge", authorName: "stranger", comment: true }])
    // No comment of the team's, which would be an instruction.
    expect(
      await test.db.activityEntry.count({ where: { type: "fixer_comment" } }),
    ).toBe(0)
    const { status } = await test.db.issue.findUniqueOrThrow({
      where: { id: at.issue.id },
    })
    expect(status).toBe("open")
  })
})
