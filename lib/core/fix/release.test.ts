import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { getFixRun } from "@/lib/core/actions/fix"
import { cardOfIssue } from "@/lib/core/cards/read"
import { executeAction } from "@/lib/core/contracts/action"
import { overrides } from "@/lib/core/overrides"
import { paths } from "@/lib/core/urls"
import type { Prisma } from "@/lib/generated/prisma/client"
import { FINDING, RELEASE } from "@/lib/strings/findings"
import { withAsk } from "@/test/ask"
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

import { fileAndWait } from "./filed-wait"
import { readFindings } from "./findings"
import { queueFixRun } from "./queue"
import { timelineOf } from "./store"
import { tick } from "./tick"
import { readWait } from "./wait"

/** A fix that needs a new version of a package from another repository. */

const KIT = "@acme/kit"
const MINUTE = 60_000

const asks = (repo: string, name: string | null = KIT) =>
  [
    withAsk("KAIDO-ABANDON: needs_person\nThe kit lacks an option."),
    `KAIDO-CHANGE: ${repo}`,
    "Title: Add the option",
    "Needed: the page has to set it.",
    ...(name ? [`Package: ${name}`] : []),
    "Wait: yes",
  ].join("\n")

describe("naming the package", () => {
  it("is read with the change and kept out of its words", () => {
    expect(readFindings(asks("acme/kit")).told).toMatchObject([
      { package: KIT, wait: true, body: "Needed: the page has to set it." },
    ])
    const [odd] = readFindings(asks("acme/kit", "../x")).told
    expect(odd!.package).toBeUndefined()
  })

  it("is read with an issue that is there", () => {
    expect(readWait(`KAIDO-WAIT: 12 live in ${KIT}\nWhy.`)).toMatchObject({
      issueNumber: 12,
      kaido: false,
      package: KIT,
    })
    expect(readWait("KAIDO-WAIT: kaido 12 live\nWhy.")).toMatchObject({
      kaido: true,
      package: null,
    })
    expect(readWait("KAIDO-WAIT: 12 live in the end\nWhy.")).toBeNull()
  })
})

describe("the wait for its version", () => {
  let test: TestDb
  let fakes: ReturnType<typeof useFakes>
  let now: Date
  let asked: string[]
  let latest: { version: string; at: Date }

  beforeAll(async () => {
    test = await createTestDb()
  })
  afterAll(() => test.close())
  beforeEach(async () => {
    resetOverrides()
    fakes = useFakes()
    now = new Date("2026-11-01T10:00:00Z")
    asked = []
    latest = { version: "1.0.0", at: new Date("2026-10-01T00:00:00Z") }
    overrides.npm = async (url) => {
      asked.push(String(url))
      return Response.json({
        "dist-tags": { latest: latest.version },
        time: { [latest.version]: latest.at.toISOString() },
      })
    }
    await test.db.organization.deleteMany()
    await test.db.fixerConnection.deleteMany()
    await test.pg.exec("DELETE FROM queue.jobs")
  })

  async function pass(minutes = 1) {
    now = new Date(now.getTime() + minutes * MINUTE)
    await tick(test.db, now)
  }
  const read = (id: string) =>
    test.db.fixRun.findUniqueOrThrow({ where: { id } })

  /** A run that works, and the public repository of the package. */
  async function setUp(
    kitData: Partial<Prisma.RepoUncheckedCreateInput> = {},
    isPrivate = false,
  ) {
    const app = await makeApp(test.db, {
      orgId: (await makeOrg(test.db, { askUntrusted: false })).id,
    })
    const { orgId } = app
    const repo = await makeRepo(test.db, {
      appId: app.id,
      private: isPrivate,
    })
    const other = await makeApp(test.db, { orgId })
    const kit = await makeRepo(test.db, {
      orgId,
      appId: other.id,
      private: false,
      ...kitData,
    })
    fakes.forge.repositories = [
      { fullName: repo.fullName, private: isPrivate, archived: false },
      {
        fullName: kit.fullName,
        private: kit.private === true,
        archived: false,
      },
    ]
    fakes.forge.inFiles.set(`"name": "${KIT}"`, [
      { path: "packages/kit/package.json", lines: `"name": "${KIT}",` },
    ])
    const issue = await makeIssue(test.db, {
      appId: app.id,
      status: "fix_running",
    })
    await makeReport(test.db, { issueId: issue.id, channel: "api" })
    const queued = await queueFixRun(test.db, {
      issueId: issue.id,
      repoId: repo.id,
    })
    if (!queued.ok) throw new Error(queued.message)
    await pass()
    return { orgId, issue, other, repo, kit, id: queued.fixRun.id }
  }
  type At = Awaited<ReturnType<typeof setUp>>

  async function say(id: string, text: string) {
    now = new Date(now.getTime() + 1000)
    fakes.fixer.set((await read(id)).sessionId!, {
      state: "turn_ended",
      lastMessage: { text, at: now.toISOString() },
    })
    await pass()
  }

  /** The other issue is solved, by a merge that Kaido hears of 8 minutes late. */
  async function solve({ kit }: At, issueId: string) {
    const mergedAt = now
    fakes.forge.openPulls.set(`${kit.fullName}#5`, {
      state: "closed",
      merged: true,
      mergedAt,
      draft: false,
      title: "Add the option",
      author: "kaido",
      head: "claude/option",
      base: "main",
      ownBranch: true,
      mergeable: null,
      blocked: false,
      headByPerson: false,
    })
    now = new Date(now.getTime() + 8 * MINUTE)
    await makeFixRun(test.db, {
      issueId,
      repoId: kit.id,
      state: "merged",
      prNumber: 5,
      finishedAt: now,
    })
    await test.db.issue.update({
      where: { id: issueId },
      data: { status: "closed", closeReason: "fixed", closedAt: now },
    })
    return mergedAt
  }

  async function waiting(at: At, name: string | null = KIT) {
    await say(at.id, asks(at.kit.fullName, name))
    const { waitingForIssueId } = await read(at.id)
    expect(waitingForIssueId).not.toBeNull()
    return waitingForIssueId!
  }
  const card = async (at: At) =>
    (await cardOfIssue(test.db, at.orgId, at.issue.number, now))!
  const lastTold = async (id: string) => {
    const { sessionId } = await read(id)
    const session = fakes.fixer.sessions.get(sessionId!)!
    return [session.run.task, ...session.messages].at(-1)
  }

  it("ends with a version from after the merge, which the session is told", async () => {
    const at = await setUp()
    const mergedAt = await solve(at, await waiting(at))
    await pass()
    expect(await read(at.id)).toMatchObject({
      state: "queued",
      releaseSince: mergedAt,
      releaseRepoId: at.kit.id,
    })
    expect(asked).toEqual(["https://registry.npmjs.org/@acme%2fkit"])
    const waits = await card(at)
    expect(waits).toMatchObject({
      question: null,
      state: {
        title: "Waiting",
        says: `for a new version of ${KIT}`,
        next: "nobody",
      },
    })
    expect(waits.link).toBeUndefined()
    const admin = await makeAdmin(test.db)
    expect(
      await executeAction(
        getFixRun,
        { db: test.db, admin, orgId: at.orgId, now },
        { runId: at.id },
      ),
    ).toMatchObject({ run: { waitingForPackage: KIT } })

    // Out before Kaido heard of the merge, and seen by the next look.
    latest = { version: "1.1.0", at: new Date(+mergedAt + 2 * MINUTE) }
    await pass(2)
    expect(asked).toHaveLength(1)
    await pass(4)
    expect(asked).toHaveLength(2)
    await pass()
    const run = await read(at.id)
    expect(run).toMatchObject({
      state: "session_running",
      waitingForIssueId: null,
    })
    expect(timelineOf(run)).toContainEqual(
      expect.objectContaining({
        event: FINDING.over,
        detail: RELEASE.isOut(KIT, "1.1.0"),
      }),
    )
    expect(await lastTold(at.id)).toContain(
      RELEASE.solved(KIT, "1.1.0", run.baseBranch),
    )
  })

  it.each<[string, Partial<Prisma.RepoUncheckedCreateInput>, string | null]>([
    ["no package is named", {}, null],
    ["the repository is private", { private: true }, KIT],
    ["the repository has no such package", {}, "@acme/other"],
  ])("ends with the merge where %s", async (_, kit, name) => {
    const at = await setUp(kit)
    await solve(at, await waiting(at, name))
    await pass()
    await pass()
    expect((await read(at.id)).state).toBe("session_running")
    expect(asked).toEqual([])
  })

  it("is kept where a person files the change for a private repository", async () => {
    const at = await setUp({}, true)
    await say(at.id, asks(at.kit.fullName))
    const finding = await test.db.fixerFinding.findFirstOrThrow()
    expect(finding).toMatchObject({ held: "private", package: KIT })
    const filed = await fileAndWait(test.db, {
      orgId: at.orgId,
      findingId: finding.id,
      by: "Kim",
      now,
    })
    expect(filed).toMatchObject({ ok: true, runWaits: true })
    await solve(at, (await read(at.id)).waitingForIssueId!)
    await pass()
    expect((await card(at)).state.reason).toBe("package")
  })

  it("asks for no name once the repository was made private", async () => {
    const at = await setUp()
    const issueId = await waiting(at)
    for (const one of fakes.forge.repositories) one.private = true
    await solve(at, issueId)
    await pass()
    expect((await read(at.id)).waitingForIssueId).toBeNull()
    expect(asked).toEqual([])
  })

  it("looks again where the forge or the registry is silent", async () => {
    const at = await setUp()
    const mergedAt = await solve(at, await waiting(at))
    fakes.forge.refuseList = true
    await pass()
    expect(await read(at.id)).toMatchObject({
      state: "queued",
      releaseSince: null,
    })
    fakes.forge.refuseList = false
    const { npm } = overrides
    overrides.npm = async () => new Response("", { status: 503 })
    await pass(6)
    expect(await read(at.id)).toMatchObject({ releaseSince: mergedAt })
    overrides.npm = npm
    latest = { version: "1.1.0", at: now }
    await pass(6)
    expect((await read(at.id)).waitingForIssueId).toBeNull()
  })

  it("starts anew where the issue is opened again", async () => {
    const at = await setUp()
    const issueId = await waiting(at)
    await solve(at, issueId)
    await pass()
    await test.db.issue.update({
      where: { id: issueId },
      data: { status: "open", closeReason: null, closedAt: null },
    })
    latest = { version: "1.1.0", at: now }
    await pass(6)
    expect(await read(at.id)).toMatchObject({
      state: "queued",
      waitingForIssueId: issueId,
      releaseSince: null,
    })
  })

  it("asks a person after 14 days", async () => {
    const at = await setUp()
    await solve(at, await waiting(at))
    await pass()
    await pass(15 * 24 * 60)
    const run = await read(at.id)
    expect(run.state).toBe("paused")
    expect(JSON.stringify(run.timeline)).toContain(RELEASE.tooLong(KIT))
  })

  it("can follow a wait for the same issue that named none", async () => {
    const at = await setUp()
    const issueId = await waiting(at, null)
    await solve(at, issueId)
    await pass()
    await pass()
    expect((await read(at.id)).state).toBe("session_running")
    const { number } = await test.db.issue.findUniqueOrThrow({
      where: { id: issueId },
    })
    await say(at.id, `KAIDO-WAIT: ${number} live in ${KIT}\nNot on npm yet.`)
    await pass()
    expect(await read(at.id)).toMatchObject({
      state: "queued",
      waitingForIssueId: issueId,
      waitPackage: KIT,
    })
    expect((await card(at)).state.reason).toBe("package")
  })

  it("shows the release that waits for a person, and asks nothing itself", async () => {
    const at = await setUp()
    await solve(at, await waiting(at))
    await pass()
    const stored = {
      number: 9,
      title: "Release",
      author: "release-bot",
      isBot: true,
      draft: false,
      base: "main",
      head: "changeset-release/main",
      ownBranch: true,
      headSha: "abc",
      headByPerson: false,
      labels: [],
      checks: "passed",
      pending: [],
      failed: [],
      cancelled: [],
      ran: ["test"],
      review: null,
      rules: null,
      conflicts: false,
      createdAt: now.toISOString(),
    }
    const snapshot = (items: object[]) =>
      test.db.pullRequestSnapshot.upsert({
        where: { repoId: at.kit.id },
        create: { repoId: at.kit.id, readAt: now, items: items as never },
        update: { items: items as never },
      })
    await snapshot([stored])
    expect(await card(at)).toMatchObject({
      question: null,
      answers: [],
      state: { reason: "package" },
      link: {
        words: RELEASE.asks,
        label: expect.stringMatching(/ PR 9$/),
        href: paths.pull(at.kit.id, 9),
      },
    })
    // Its checks still run, it is no release, or it is a stranger's.
    for (const other of [
      { checks: "running", pending: ["test"] },
      { head: "claude/other" },
      { ownBranch: false },
    ]) {
      await snapshot([{ ...stored, ...other }])
      expect((await card(at)).link).toBeUndefined()
    }
  })
})
