import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest"

import { makeApp, makeRepo } from "@/test/factories"
import { createTestDb, type TestDb } from "@/test/db"
import { resetOverrides, useFakes } from "@/test/fakes"

import { confirmReport, ingestReport } from "./ingest"
import { recordSpam } from "@/lib/core/reporters/spam"
import type { IngestInput } from "@/lib/core/contracts/seams"

let test: TestDb
let fakes: ReturnType<typeof useFakes>

beforeAll(async () => {
  test = await createTestDb()
})
afterAll(() => test.close())
beforeEach(() => {
  fakes = useFakes()
})
afterEach(resetOverrides)

const send = async (
  appId: string,
  text: string,
  more: Partial<IngestInput> = {},
) => {
  const result = await ingestReport(test.db, {
    appId,
    channel: "api",
    text,
    reporter: { externalId: "u1", email: "u1@example.org" },
    ...more,
  })
  if (!result.ok) throw new Error(`${result.code}: ${result.message}`)
  return result
}

const hooked = () =>
  makeApp(test.db, { webhookUrl: "https://app.example/hook" })

describe("matching", () => {
  it("opens an issue and watches it for the reporter", async () => {
    const app = await hooked()
    const { issue, report, outcome } = await send(app.id, "Sync is broken")
    expect(outcome).toBe("new")
    expect(report).toMatchObject({
      mergeKind: "new",
      needsEmbedding: false,
      trust: "unverified_email",
    })
    const watchers = await test.db.watcher.findMany({
      where: { issueId: issue!.id },
    })
    expect(watchers.map((w) => w.channel)).toEqual(["webhook"])
    const settings = await test.db.installSettings.findUnique({
      where: { id: "install" },
    })
    expect(settings?.embeddingFingerprint).toBe("fake:fake:1024")
  })

  it("merges a copy, adds a watcher and tells only them, once", async () => {
    const app = await hooked()
    const first = await send(app.id, "Export fails")
    const other = { reporter: { externalId: "u2", email: "u2@example.org" } }
    const second = await send(app.id, "Export fails", other)
    await send(app.id, "Export fails", other)

    expect(second.outcome).toBe("merged")
    expect(second.issue!.id).toBe(first.issue!.id)
    expect(second.report.similarity).toBeCloseTo(1)
    const issue = await test.db.issue.findUniqueOrThrow({
      where: { id: first.issue!.id },
      include: { watchers: true, notifications: true },
    })
    expect(issue.reportCount).toBe(3)
    expect(issue.watchers).toHaveLength(2)
    expect(issue.notifications).toHaveLength(1)
    expect(issue.notifications[0]).toMatchObject({
      kind: "merged",
      payload: { body: `We've added this to #${issue.number}.` },
    })
  })

  it("marks a near match as a maybe-duplicate, and a far one as new", async () => {
    const app = await makeApp(test.db)
    fakes.embeddings.setSimilarity("Login loops", "Sign in loops", 0.85)
    fakes.embeddings.setSimilarity("Login loops", "Dark mode please", 0.5)
    const first = await send(app.id, "Login loops")
    const near = await send(app.id, "Sign in loops")
    const far = await send(app.id, "Dark mode please")
    expect(near.outcome).toBe("maybe_duplicate")
    expect(near.issue!.maybeDuplicateOfId).toBe(first.issue!.id)
    expect(near.report.similarity).toBeCloseTo(0.85)
    expect(far.outcome).toBe("new")
    expect(far.issue!.maybeDuplicateOfId).toBeNull()
  })

  it("keeps apps apart and skips issues closed long ago", async () => {
    const [one, two] = [await makeApp(test.db), await makeApp(test.db)]
    const first = await send(one.id, "Same words")
    expect((await send(two.id, "Same words")).outcome).toBe("new")

    const close = (daysAgo: number) =>
      test.db.issue.update({
        where: { id: first.issue!.id },
        data: {
          status: "closed",
          closedAt: new Date(Date.now() - daysAgo * 86_400_000),
        },
      })
    await close(5)
    expect((await send(one.id, "Same words")).outcome).toBe("merged")
    await close(40)
    expect((await send(one.id, "Same words")).outcome).toBe("new")
  })

  it("attaches to the original of an issue closed as a duplicate", async () => {
    const app = await makeApp(test.db)
    const original = await send(app.id, "Original words")
    const copy = await send(app.id, "Copy words")
    await test.db.issue.update({
      where: { id: copy.issue!.id },
      data: {
        status: "closed",
        closedAt: new Date(),
        duplicateOfId: original.issue!.id,
      },
    })
    const again = await send(app.id, "Copy words")
    expect(again.issue!.id).toBe(original.issue!.id)
  })

  it("merges copies sent at the same time", async () => {
    const app = await makeApp(test.db)
    const results = await Promise.all(
      [1, 2, 3].map(() => send(app.id, "All at once")),
    )
    expect(new Set(results.map((r) => r.issue!.id)).size).toBe(1)
  })

  it("stores the report during an embedding outage", async () => {
    const app = await makeApp(test.db)
    fakes.embeddings.down = true
    const { report, outcome } = await send(app.id, "Nobody can embed this")
    expect(outcome).toBe("new")
    expect(report.needsEmbedding).toBe(true)
  })
})

describe("who may report", () => {
  it("rejects a trust level the app does not accept", async () => {
    const app = await makeApp(test.db, { acceptedTrust: ["verified_email"] })
    const post = (reporter: IngestInput["reporter"]) =>
      ingestReport(test.db, {
        appId: app.id,
        channel: "api",
        text: "Hello",
        reporter,
      })
    expect(await post({ externalId: "a" })).toMatchObject({
      code: "FORBIDDEN",
    })
    expect(
      await post({ externalId: "a", email: "a@example.org" }),
    ).toMatchObject({ code: "FORBIDDEN" })
    expect(
      await post({
        externalId: "a",
        email: "a@example.org",
        emailTrusted: true,
      }),
    ).toMatchObject({ ok: true })
  })

  it("rejects a blocked reporter", async () => {
    const app = await makeApp(test.db)
    await send(app.id, "First")
    await test.db.reporter.updateMany({
      where: { appId: app.id },
      data: { blockedAt: new Date() },
    })
    const result = await ingestReport(test.db, {
      appId: app.id,
      channel: "api",
      text: "Second",
      reporter: { externalId: "u1", email: "u1@example.org" },
    })
    expect(result).toMatchObject({ code: "FORBIDDEN" })
    expect(await test.db.report.count({ where: { appId: app.id } })).toBe(1)
  })

  it("folds 100 copies into one issue and flags the reporter", async () => {
    const app = await hooked()
    const now = new Date("2026-12-22T10:00:00Z")
    for (let i = 0; i < 99; i++) await send(app.id, "Flood", { now })
    const flagged = () =>
      test.db.reporter.findFirstOrThrow({ where: { appId: app.id } })
    expect((await flagged()).flaggedAt).toBeNull()
    await send(app.id, "Flood", { now })
    expect(await flagged()).toMatchObject({
      flagReason: "flood",
      reportCount: 100,
      collapsedCount: 99,
    })
    expect(await test.db.issue.count({ where: { appId: app.id } })).toBe(1)
    expect(
      await test.db.notification.count({ where: { issue: { appId: app.id } } }),
    ).toBe(0)
  }, 120_000)

  it("flags a reporter at 20 spam verdicts", async () => {
    const app = await makeApp(test.db)
    const { report } = await send(app.id, "Buy followers")
    for (let i = 0; i < 19; i++) await recordSpam(test.db, report.reporterId)
    const reporter = () =>
      test.db.reporter.findUniqueOrThrow({ where: { id: report.reporterId } })
    expect((await reporter()).flaggedAt).toBeNull()
    await recordSpam(test.db, report.reporterId)
    expect(await reporter()).toMatchObject({
      spamCount: 20,
      flagReason: "spam",
    })
  })
})

describe("replies", () => {
  it("adds a reply to its issue and reopens a waiting one", async () => {
    const app = await makeApp(test.db)
    const first = await send(app.id, "It crashes")
    await test.db.issue.update({
      where: { id: first.issue!.id },
      data: { status: "waiting_reporter" },
    })
    const reply = await send(app.id, "On Safari", {
      issueNumber: first.issue!.number,
    })
    expect(reply.outcome).toBe("reply")
    expect(reply.report.kind).toBe("reply")
    expect(reply.issue).toMatchObject({
      id: first.issue!.id,
      status: "open",
      reportCount: 1,
    })
  })

  it("does not reply on another app's issue", async () => {
    const app = await makeApp(test.db)
    const sibling = await makeApp(test.db, { orgId: app.orgId })
    const first = await send(app.id, "Mine")
    const result = await ingestReport(test.db, {
      appId: sibling.id,
      channel: "api",
      text: "Theirs",
      reporter: { externalId: "x", email: "x@example.org" },
      issueNumber: first.issue!.number,
    })
    expect(result).toMatchObject({ code: "NOT_FOUND" })
  })
})

describe("the forge inlet", () => {
  it("takes an issue once and reads later comments as replies", async () => {
    const appId = (await makeApp(test.db)).id
    const repo = await makeRepo(test.db, { appId })
    const forge = {
      repoId: repo.id,
      ref: "issue:12",
      issueNumber: 12,
      url: "https://forge.example/acme/app/issues/12",
    }
    const input = {
      channel: "forge" as const,
      reporter: { forgeLogin: "sam" },
      forge,
    }
    const first = await send(appId, "From the forge", input)
    expect(first.issue).toMatchObject({ forgeRepoId: repo.id, forgeNumber: 12 })
    expect(first.report.trust).toBe("forge_account")
    expect((await send(appId, "From the forge", input)).outcome).toBe(
      "already_received",
    )
    const comment = await send(appId, "Still happens", {
      ...input,
      forge: { ...forge, ref: "comment:3" },
    })
    expect(comment.outcome).toBe("reply")
    expect(comment.issue!.id).toBe(first.issue!.id)
  })
})

describe("holding for confirmation", () => {
  it("reaches an issue when the address is confirmed", async () => {
    const app = await makeApp(test.db, { acceptedTrust: ["verified_email"] })
    const held = await send(app.id, "Portal report", {
      channel: "portal",
      reporter: { email: "Jan@Example.org" },
      holdForConfirmation: true,
    })
    expect(held).toMatchObject({ outcome: "held", issue: null })
    expect(await test.db.issue.count({ where: { appId: app.id } })).toBe(0)

    const done = await confirmReport(test.db, { reportId: held.report.id })
    expect(done).toMatchObject({
      ok: true,
      outcome: "new",
      report: { trust: "verified_email", pendingEmail: false },
    })
    const watcher = await test.db.watcher.findFirstOrThrow({
      where: { reporterId: held.report.reporterId },
    })
    expect(watcher.channel).toBe("email")
    expect(
      await confirmReport(test.db, { reportId: held.report.id }),
    ).toMatchObject({ ok: true, outcome: "already_received" })
  })
})
