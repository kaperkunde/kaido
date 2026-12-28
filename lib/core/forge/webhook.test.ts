import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest"

import { pullRequestMerged } from "@/lib/core/fix/hooks"
import { ingestReport } from "@/lib/core/intake/ingest"
import { signBody } from "@/lib/core/security/hmac"
import { createTestDb, type TestDb } from "@/test/db"
import {
  makeApp,
  makeConnection,
  makeGithubApp,
  makeRepo,
} from "@/test/factories"

import { KAIDO_MARKER } from "./marker"
import { handleForgeWebhook } from "./webhook"

vi.mock("@/lib/core/fix/hooks", () => ({ pullRequestMerged: vi.fn() }))
vi.mock("@/lib/core/intake/ingest", async (original) => {
  const real = await original<typeof import("@/lib/core/intake/ingest")>()
  return { ...real, ingestReport: vi.fn(real.ingestReport) }
})

let delivery = 0
let number = 0

// Each issue gets its own title: identical texts are merged as duplicates.
const issue = (extra: object = {}) => ({
  number: ++number,
  title: `Sync fails ${number}`,
  body: "401 after renaming",
  state: "open",
  html_url: "https://github.com/acme/web/issues/1",
  user: { login: "sam", type: "User" },
  created_at: "2026-12-01T10:00:00Z",
  updated_at: "2026-12-01T10:00:00Z",
  ...extra,
})

describe("forge webhooks", () => {
  let test: TestDb
  let repoId: string
  let installationId: number
  let fullName: string
  beforeAll(async () => {
    test = await createTestDb()
    await makeGithubApp(test.db)
    const app = await makeApp(test.db)
    const connection = await makeConnection(test.db, { orgId: app.orgId })
    const repo = await makeRepo(test.db, {
      appId: app.id,
      connectionId: connection.id,
    })
    repoId = repo.id
    fullName = repo.fullName
    installationId = Number(connection.installationId)
  })
  afterAll(() => test.close())
  beforeEach(() => vi.clearAllMocks())

  async function send(
    event: string,
    payload: object,
    { secret = "test-secret", id = `d${++delivery}` } = {},
  ) {
    const rawBody = JSON.stringify({
      installation: { id: installationId },
      repository: { full_name: fullName },
      ...payload,
    })
    return handleForgeWebhook(test.db, {
      provider: "github",
      rawBody,
      headers: new Headers({
        "x-github-event": event,
        "x-github-delivery": id,
        "x-hub-signature-256": signBody(secret, rawBody),
      }),
    })
  }

  const issueFor = (forgeNumber: number) =>
    test.db.issue.findUnique({
      where: {
        forgeRepoId_forgeNumber: { forgeRepoId: repoId, forgeNumber },
      },
      include: { reports: true, watchers: true },
    })

  it("refuses a bad or missing signature", async () => {
    const answer = await send(
      "issues",
      { action: "opened", issue: issue() },
      { secret: "wrong" },
    )
    expect(answer.status).toBe(401)
    expect(ingestReport).not.toHaveBeenCalled()
    expect(await test.db.forgeDelivery.count()).toBe(0)
  })

  it("turns an opened issue into a report, once", async () => {
    const opened = issue()
    const payload = { action: "opened", issue: opened }
    expect((await send("issues", payload, { id: "same" })).status).toBe(202)
    await send("issues", payload, { id: "same" })
    // The same issue under a new delivery id is still the same issue.
    await send("issues", payload)
    expect(ingestReport).toHaveBeenCalledTimes(1)
    expect(vi.mocked(ingestReport).mock.calls[0]?.[1]).toMatchObject({
      channel: "forge",
      text: `Sync fails ${opened.number}\n\n401 after renaming`,
      reporter: { forgeLogin: "sam" },
      forge: { repoId, ref: `issue:${opened.number}` },
    })
    const stored = await issueFor(opened.number)
    expect(stored?.reports).toMatchObject([
      { forgeRef: `issue:${opened.number}`, trust: "forge_account" },
    ])
    expect(stored?.watchers).toMatchObject([{ channel: "forge" }])
  })

  it("follows edits, closing and reopening", async () => {
    const opened = issue()
    await send("issues", { action: "opened", issue: opened })
    await send("issues", {
      action: "edited",
      issue: { ...opened, body: "Now with a stack trace" },
    })
    expect((await issueFor(opened.number))?.reports[0]?.text).toContain(
      "stack trace",
    )
    await send("issues", {
      action: "closed",
      issue: { ...opened, state: "closed" },
    })
    expect(await issueFor(opened.number)).toMatchObject({
      status: "closed",
      closeReason: "fixed",
    })
    await send("issues", { action: "reopened", issue: opened })
    expect(await issueFor(opened.number)).toMatchObject({
      status: "open",
      closeReason: null,
    })
  })

  it("keeps the original open when a merged duplicate is closed", async () => {
    const original = issue()
    await send("issues", { action: "opened", issue: original })
    const copy = issue({ title: original.title })
    await send("issues", { action: "opened", issue: copy })
    expect(await issueFor(copy.number)).toBeNull()
    await send("issues", {
      action: "closed",
      issue: { ...copy, state: "closed" },
    })
    expect(await issueFor(original.number)).toMatchObject({
      status: "new",
      closeReason: null,
      reportCount: 2,
    })
  })

  it("leaves bots out unless the repository asks for them", async () => {
    const bot = { login: "dependabot[bot]", type: "Bot" }
    await send("issues", { action: "opened", issue: issue({ user: bot }) })
    expect(ingestReport).not.toHaveBeenCalled()
    await test.db.repo.updateMany({ data: { pullBotIssues: true } })
    await send("issues", { action: "opened", issue: issue({ user: bot }) })
    expect(ingestReport).toHaveBeenCalledTimes(1)
    await test.db.repo.updateMany({ data: { pullBotIssues: false } })
  })

  it("never reads back its own writing", async () => {
    await test.db.repo.updateMany({ data: { pullBotIssues: true } })
    await send("issues", {
      action: "opened",
      issue: issue({ user: { login: "kaido-test[bot]", type: "Bot" } }),
    })
    await send("issues", {
      action: "opened",
      issue: issue({ body: `Summary\n\n${KAIDO_MARKER}` }),
    })
    expect(ingestReport).not.toHaveBeenCalled()
    await test.db.repo.updateMany({ data: { pullBotIssues: false } })
  })

  it("takes the reporter's comment as a reply only when asked", async () => {
    const opened = issue()
    await send("issues", { action: "opened", issue: opened })
    vi.clearAllMocks()
    let id = 100
    const comment = (login: string, body: string) =>
      send("issue_comment", {
        action: "created",
        issue: opened,
        comment: {
          id: ++id,
          body,
          user: { login, type: "User" },
          created_at: "2026-12-02T00:00:00Z",
        },
      })

    await comment("sam", "Any news?")
    expect(ingestReport).not.toHaveBeenCalled()

    const stored = await issueFor(opened.number)
    await test.db.issue.update({
      where: { id: stored!.id },
      data: { status: "waiting_reporter" },
    })
    await comment("someone-else", "Me too")
    await comment("sam", `> Which device?\n\n${KAIDO_MARKER}`)
    expect(ingestReport).not.toHaveBeenCalled()

    // Quoting Kaido and answering below is a reply.
    await comment("sam", `> Which device?\n> ${KAIDO_MARKER}\n\nAn iPhone.`)
    expect(vi.mocked(ingestReport).mock.calls[0]?.[1]).toMatchObject({
      issueNumber: stored!.number,
      forge: { ref: `comment:${id}` },
    })
  })

  it("passes merged pull requests to the fixer", async () => {
    await send("pull_request", {
      action: "closed",
      pull_request: { number: 7, merged: false },
    })
    await send("pull_request", {
      action: "closed",
      pull_request: { number: 8, merged: true },
    })
    expect(pullRequestMerged).toHaveBeenCalledTimes(1)
    expect(pullRequestMerged).toHaveBeenCalledWith(test.db, {
      repoId,
      prNumber: 8,
    })
  })

  it("has a run looked at whose pull request was merged or closed", async () => {
    const { orgId } = await test.db.repo.findUniqueOrThrow({
      where: { id: repoId },
    })
    await test.db.pullRun.create({
      data: {
        orgId,
        repoId,
        prNumber: 21,
        activeKey: `${repoId}#21`,
        title: "Change",
        headRef: "topic",
        baseRef: "main",
        state: "running",
        trigger: "button",
        startSha: "a",
        headSha: "a",
      },
    })
    const jobs = async () =>
      (
        await test.pg.query("SELECT * FROM queue.jobs WHERE scope_id = $1", [
          repoId,
        ])
      ).rows.length
    const closed = (number: number, merged: boolean) =>
      send("pull_request", {
        action: "closed",
        pull_request: { number, merged },
      })
    await test.pg.exec("DELETE FROM queue.jobs")
    await closed(22, true)
    expect(await jobs()).toBe(0)
    for (const merged of [true, false]) {
      await closed(21, merged)
      expect(await jobs()).toBe(1)
      await test.pg.exec("DELETE FROM queue.jobs")
    }
  })

  it("delivers again what failed the first time", async () => {
    vi.mocked(pullRequestMerged).mockRejectedValueOnce(new Error("down"))
    const payload = {
      action: "closed",
      pull_request: { number: 9, merged: true },
    }
    await expect(
      send("pull_request", payload, { id: "retry" }),
    ).rejects.toThrow("down")
    await send("pull_request", payload, { id: "retry" })
    expect(pullRequestMerged).toHaveBeenCalledTimes(2)
  })

  it("marks repositories the App lost, without deleting them", async () => {
    const state = () =>
      test.db.repo.findUniqueOrThrow({ where: { id: repoId } })
    await send("installation_repositories", {
      action: "removed",
      repositories_removed: [{ full_name: fullName }],
    })
    expect(await state()).toMatchObject({ syncState: "error" })
    await send("installation", { action: "unsuspend" })
    expect(await state()).toMatchObject({
      syncState: "webhook",
      syncError: null,
    })
    await send("installation", { action: "deleted" })
    expect(await state()).toMatchObject({ syncState: "error" })
  })

  it("checks a Forgejo delivery against its connection", async () => {
    const app = await makeApp(test.db)
    const connection = await makeConnection(test.db, {
      orgId: app.orgId,
      provider: "forgejo",
    })
    const repo = await makeRepo(test.db, {
      appId: app.id,
      connectionId: connection.id,
      fullName: "acme/forgejo",
    })
    const opened = issue()
    const rawBody = JSON.stringify({
      action: "opened",
      issue: opened,
      repository: { full_name: "acme/forgejo" },
    })
    const deliver = (secret: string, connectionId: string | null) =>
      handleForgeWebhook(test.db, {
        provider: "forgejo",
        connectionId,
        rawBody,
        headers: new Headers({
          "x-forgejo-event": "issues",
          "x-forgejo-delivery": "f1",
          "x-forgejo-signature": signBody(secret, rawBody).slice(7),
        }),
      })
    expect((await deliver("nope", connection.id)).status).toBe(401)
    expect((await deliver("test-secret", null)).status).toBe(401)
    expect((await deliver("test-secret", connection.id)).status).toBe(202)
    expect(await test.db.report.count({ where: { repoId: repo.id } })).toBe(1)
  })
})
