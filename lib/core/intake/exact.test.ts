import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest"

import type { IngestInput } from "@/lib/core/contracts/seams"
import { reembedBatch } from "@/lib/core/embeddings/reembed"
import { issuesToReview } from "@/lib/core/review/select"
import { createRequest } from "@/lib/core/trust/request"
import { makeAdmin, makeApp, makeRepo } from "@/test/factories"
import { createTestDb, type TestDb } from "@/test/db"
import { resetOverrides, useFakes } from "@/test/fakes"

import { exactIssue, hasNews } from "./exact"
import { confirmReport, ingestReport } from "./ingest"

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

let senders = 0
const send = async (
  appId: string,
  text: string,
  more: Partial<IngestInput> = {},
) => {
  const n = ++senders
  const result = await ingestReport(test.db, {
    appId,
    channel: "api",
    text,
    reporter: { externalId: `u${n}`, email: `u${n}@example.org` },
    ...more,
  })
  if (!result.ok) throw new Error(`${result.code}: ${result.message}`)
  return result
}

const ERROR = "Export crashed\n\nTypeError: x is undefined\n  at save (a.js:10)"

const stored = (id: string) =>
  test.db.report.findUniqueOrThrow({ where: { id } })

const close = (id: string, daysAgo: number) =>
  test.db.issue.update({
    where: { id },
    data: {
      status: "closed",
      closeReason: "fixed",
      closedAt: new Date(Date.now() - daysAgo * 86_400_000),
    },
  })

describe("an exact copy", () => {
  it("joins the issue without an embedding call", async () => {
    const app = await makeApp(test.db, {
      webhookUrl: "https://app.example/hook",
      // No threshold stands between a text and itself.
      dedupeLow: 1,
      dedupeHigh: 1,
    })
    const first = await send(app.id, ERROR)
    const second = await send(app.id, ERROR)

    expect(fakes.embeddings.calls).toEqual([ERROR])
    expect(second.outcome).toBe("merged")
    expect(second.issue!.id).toBe(first.issue!.id)
    expect(second.issue!.reportCount).toBe(2)
    expect(second.report).toMatchObject({
      mergeKind: "auto_merged",
      similarity: 1,
      // It has the first one's vector.
      needsEmbedding: false,
    })
    const issue = await test.db.issue.findUniqueOrThrow({
      where: { id: first.issue!.id },
      include: { watchers: true, notifications: true },
    })
    expect(issue.watchers).toHaveLength(2)
    expect(issue.notifications).toHaveLength(1)
    expect(issue.notifications[0]).toMatchObject({ kind: "merged" })
  })

  it("is found with no embeddings at all, and embedded once later", async () => {
    const app = await makeApp(test.db)
    fakes.embeddings.down = true
    const first = await send(app.id, "Nothing embeds this")
    const second = await send(app.id, "Nothing embeds this")
    expect(second.issue!.id).toBe(first.issue!.id)
    expect(second.report.needsEmbedding).toBe(true)

    fakes.embeddings.down = false
    await reembedBatch(test.db, { limit: 500 })
    expect((await stored(second.report.id)).needsEmbedding).toBe(false)
    expect(fakes.embeddings.calls).toContain("Nothing embeds this")
  })

  it.each([
    ["line endings", ERROR.replaceAll("\n", "\r\n")],
    ["spacing", `\n  ${ERROR.replaceAll(" ", "  \t")}  \n\n`],
    ["no-break spaces", ERROR.replace(" crashed", "\u2003crashed")],
  ])("sets aside %s", async (_, copy) => {
    const app = await makeApp(test.db)
    fakes.embeddings.down = true
    const first = await send(app.id, ERROR)
    expect((await send(app.id, copy)).issue!.id).toBe(first.issue!.id)
  })

  it("sets aside the Unicode form", async () => {
    const app = await makeApp(test.db)
    fakes.embeddings.down = true
    const first = await send(app.id, "Caf\u00e9 crashes")
    const second = await send(app.id, "Cafe\u0301 crashes")
    expect(second.issue!.id).toBe(first.issue!.id)
  })

  it.each([
    ["a number", ERROR.replace("10", "11")],
    ["case", ERROR.replace("TypeError", "typeerror")],
    ["punctuation", `${ERROR}?`],
    ["a word break", ERROR.replace("TypeError", "Type Error")],
    ["a compatibility character", ERROR.replace("10", "1\u2070")],
  ])("keeps %s apart", async (_, other) => {
    const app = await makeApp(test.db)
    fakes.embeddings.down = true
    await send(app.id, ERROR)
    expect((await send(app.id, other)).outcome).toBe("new")
  })

  it("keeps apps apart", async () => {
    const [one, two] = [await makeApp(test.db), await makeApp(test.db)]
    fakes.embeddings.down = true
    await send(one.id, ERROR)
    expect((await send(two.id, ERROR)).outcome).toBe("new")
  })

  it("merges copies sent at the same time", async () => {
    const app = await makeApp(test.db)
    fakes.embeddings.down = true
    const results = await Promise.all(
      [1, 2, 3].map(() => send(app.id, "At the same moment")),
    )
    expect(new Set(results.map((r) => r.issue!.id)).size).toBe(1)
    expect(results.map((r) => r.outcome).sort()).toEqual([
      "merged",
      "merged",
      "new",
    ])
  })

  it("joins a recently closed issue and not an old one", async () => {
    const app = await makeApp(test.db)
    const first = await send(app.id, ERROR)
    await close(first.issue!.id, 5)
    const soon = await send(app.id, ERROR)
    expect(soon.issue).toMatchObject({
      id: first.issue!.id,
      status: "closed",
    })
    await close(first.issue!.id, 40)
    const late = await send(app.id, ERROR)
    expect(late.outcome).toBe("new")
    // The new, open one now takes the copies.
    await close(first.issue!.id, 1)
    expect((await send(app.id, ERROR)).issue!.id).toBe(late.issue!.id)
  })

  it("answers with the original of a duplicate", async () => {
    const app = await makeApp(test.db)
    fakes.embeddings.down = true
    const original = await send(app.id, "Original words")
    const copy = await send(app.id, "Copy words")
    await close(copy.issue!.id, 90)
    await test.db.issue.update({
      where: { id: copy.issue!.id },
      data: { duplicateOfId: original.issue!.id },
    })
    expect((await send(app.id, "Copy words")).issue!.id).toBe(
      original.issue!.id,
    )
  })

  it("is matched when a held report is confirmed", async () => {
    const app = await makeApp(test.db)
    const first = await send(app.id, ERROR)
    const held = await send(app.id, ERROR, {
      channel: "portal",
      reporter: { email: "held@example.org" },
      holdForConfirmation: true,
    })
    expect(held).toMatchObject({ outcome: "held", issue: null })
    const done = await confirmReport(test.db, { reportId: held.report.id })
    expect(done).toMatchObject({
      ok: true,
      outcome: "merged",
      issue: { id: first.issue!.id },
    })
    expect(fakes.embeddings.calls).toEqual([ERROR])
  })

  it("does not take the text of a held report or of a reply", async () => {
    const app = await makeApp(test.db)
    await send(app.id, "Waits for its address", {
      channel: "portal",
      reporter: { email: "w@example.org" },
      holdForConfirmation: true,
    })
    expect((await send(app.id, "Waits for its address")).outcome).toBe("new")
    const issue = await send(app.id, "Something broke")
    const reply = await send(app.id, "Still happens", {
      issueNumber: issue.issue!.number,
    })
    expect(reply.outcome).toBe("reply")
    expect((await send(app.id, "Still happens")).outcome).toBe("new")
  })

  it("keeps an admin's own request, flagged as the same", async () => {
    const app = await makeApp(test.db)
    const admin = await makeAdmin(test.db)
    const first = await send(app.id, "Add an export button")
    const filed = await createRequest(test.db, {
      orgId: app.orgId,
      app: app.slug,
      text: "Add an export button",
      by: { userId: admin.id, name: admin.name },
      throughMcp: false,
      now: new Date(),
    })
    expect(filed.ok).toBe(true)
    const own = await test.db.issue.findMany({
      where: { appId: app.id, maybeDuplicateOfId: first.issue!.id },
      include: { reports: true },
    })
    expect(own).toHaveLength(1)
    expect(own[0]!.reports[0]).toMatchObject({
      mergeKind: "maybe",
      similarity: 1,
      needsEmbedding: false,
    })
  })

  it("is not matched while the app is undecided", async () => {
    const app = await makeApp(test.db)
    const first = await send(app.id, ERROR)
    const held = await send(app.id, ERROR, { appRouting: true })
    expect(held.outcome).toBe("new")
    expect(held.issue!.id).not.toBe(first.issue!.id)
  })

  it("adds an imported repository issue's copy, keeping both", async () => {
    const appId = (await makeApp(test.db)).id
    const repo = await makeRepo(test.db, { appId })
    const issue = (n: number) => ({
      channel: "forge" as const,
      reporter: { forgeLogin: "sam" },
      metadata: { imported: true },
      forge: {
        repoId: repo.id,
        ref: `issue:${n}`,
        issueNumber: n,
        url: `https://forge.example/i/${n}`,
      },
    })
    const first = await send(appId, "Same forge words", issue(1))
    const second = await send(appId, "Same forge words", issue(2))
    expect(second.issue).toMatchObject({
      id: first.issue!.id,
      forgeNumber: 1,
    })
    expect((await stored(second.report.id)).forgeRef).toBe("issue:2")
    expect(
      await test.db.notification.count({
        where: { issueId: first.issue!.id },
      }),
    ).toBe(0)
  })

  it("follows a text that was edited, using the index", async () => {
    const app = await makeApp(test.db)
    const first = await send(app.id, "Before the edit")
    await test.db.report.update({
      where: { id: first.report.id },
      data: { text: "After the edit" },
    })
    const found = (text: string) =>
      exactIssue(test.db, { appId: app.id, text, now: new Date() })
    expect(await found("Before the edit")).toBeNull()
    expect(await found("After the edit")).toMatchObject({
      issueId: first.issue!.id,
    })

    await test.pg.exec("SET enable_seqscan = off")
    const plan = await test.pg.query<{ "QUERY PLAN": string }>(
      `EXPLAIN SELECT 1 FROM "Report" r WHERE r."appId" = 'a'
       AND md5(report_text_key(r."text")) = md5(report_text_key('b'::text))`,
    )
    await test.pg.exec("RESET enable_seqscan")
    const lines = plan.rows.map((row) => row["QUERY PLAN"]).join("\n")
    expect(lines).toMatch(/Index Cond:.*md5/)
  })
})

describe("what a copy means for the review", () => {
  const reviewed = async (appId: string, issueId: string) => {
    await test.db.issue.update({
      where: { id: issueId },
      data: { status: "open", lastReviewedAt: new Date() },
    })
    const app = await test.db.app.findUniqueOrThrow({ where: { id: appId } })
    return async () => (await issuesToReview(test.db, app.orgId)).length
  }
  const later = () => ({ now: new Date(Date.now() + 60_000) })

  it("does not ask for another review", async () => {
    const app = await makeApp(test.db)
    const first = await send(app.id, ERROR)
    const due = await reviewed(app.id, first.issue!.id)
    await send(app.id, ERROR, later())
    await send(app.id, ` ${ERROR}\r\n`, later())
    expect(await due()).toBe(0)

    fakes.embeddings.setSimilarity(ERROR, "It also loses my file", 0.99)
    await send(app.id, "It also loses my file", later())
    expect(await due()).toBe(1)
  })

  it("counts two new copies of a text nobody has read", async () => {
    const app = await makeApp(test.db)
    const first = await send(app.id, ERROR)
    const at = new Date()
    await send(app.id, "More detail", {
      ...later(),
      issueNumber: first.issue!.number,
    })
    expect(await hasNews(test.db, first.issue!.id, at)).toBe(true)
  })
})
