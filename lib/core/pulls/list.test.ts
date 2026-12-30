import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest"

import type { ForgeOpenPullRequest } from "@/lib/core/contracts/forge"
import { PERMISSION } from "@/lib/strings/fix"
import { createTestDb, type TestDb } from "@/test/db"
import {
  makeAdmin,
  makeApp,
  makeConnection,
  makeFixRun,
  makeGithubApp,
  makeIssue,
  makeRepo,
} from "@/test/factories"
import { mcpCall } from "@/test/mcp"

import { listOpenPulls } from "./list"

const day = (n: number) => new Date(Date.UTC(2026, 11, n))

const pull = (number: number, extra: Partial<ForgeOpenPullRequest> = {}) => ({
  number,
  title: `Change ${number}`,
  author: "sam",
  isBot: false,
  draft: false,
  base: "main",
  head: `topic-${number}`,
  ownBranch: true,
  headSha: `head-${number}`,
  headByPerson: true,
  labels: [] as string[],
  checks: "passed" as const,
  conflicts: false,
  createdAt: day(number),
  ...extra,
})

const kaido = { author: "kaido-test", isBot: true }
const renovate = { author: "renovate", isBot: true }

describe("the list of open pull requests", () => {
  let test: TestDb
  beforeAll(async () => {
    test = await createTestDb()
    await makeGithubApp(test.db)
  })
  afterAll(() => test.close())
  beforeEach(async () => {
    await test.db.organization.deleteMany()
  })

  const stored = (
    repoId: string,
    pulls: ReturnType<typeof pull>[],
    extra: object = {},
  ) =>
    test.db.pullRequestSnapshot.create({
      data: {
        repoId,
        items: JSON.parse(JSON.stringify(pulls)),
        readAt: day(20),
        triedAt: day(20),
        ...extra,
      },
    })

  async function setup() {
    const app = await makeApp(test.db)
    const repo = await makeRepo(test.db, {
      appId: app.id,
      fullName: "acme/web",
    })
    return { app, repo, orgId: app.orgId }
  }

  it("puts Kaido's first, then people's, then bots', newest first", async () => {
    const { repo, orgId } = await setup()
    await stored(repo.id, [
      pull(1, kaido),
      pull(2),
      pull(3, renovate),
      pull(4),
      pull(5, kaido),
      pull(6, renovate),
    ])
    const result = await listOpenPulls(test.db, orgId)
    expect(result.items.map((item) => [item.number, item.openedBy])).toEqual([
      [5, "kaido"],
      [1, "kaido"],
      [4, "people"],
      [2, "people"],
      [6, "bots"],
      [3, "bots"],
    ])
    expect(result.counts).toEqual({ kaido: 2, people: 2, bots: 2 })
    expect(result.total).toBe(6)
  })

  it("waits for the first repair check and asks about the protected merge on green", async () => {
    const { app, repo, orgId } = await setup()
    const issue = await makeIssue(test.db, { appId: app.id })
    const run = await makeFixRun(test.db, {
      issueId: issue.id,
      repoId: repo.id,
      prNumber: 8,
      state: "pr_for_human",
      sessionId: "original",
      headSha: pull(8).headSha,
      protectedFiles: [".github/workflows/build.yml"],
    })
    await stored(repo.id, [pull(8, { ...kaido, checks: "failed" })])
    const card = async () => (await listOpenPulls(test.db, orgId)).items[0]
    expect(await card()).toMatchObject({ needsYou: false, ask: null })
    await test.db.fixRun.update({
      where: { id: run.id },
      data: { ciState: "needs review" },
    })
    expect(await card()).toMatchObject({ needsYou: true })
    await test.db.pullRequestSnapshot.deleteMany()
    await stored(repo.id, [pull(8, kaido)])
    expect(await card()).toMatchObject({
      needsYou: true,
      ask: { question: expect.stringContaining("protected") },
    })
  })

  it("needs nobody while its fix run waits for its turn", async () => {
    const { app, repo, orgId } = await setup()
    const issue = await makeIssue(test.db, { appId: app.id })
    const run = await makeFixRun(test.db, {
      issueId: issue.id,
      repoId: repo.id,
      prNumber: 8,
      branch: "kaido/fix-1",
      state: "pr_for_human",
      ciState: "waiting for its turn",
      headSha: pull(8).headSha,
    })
    const labelled = { ...kaido, head: "kaido/fix-1", labels: ["needs-human"] }
    await stored(repo.id, [pull(8, labelled)])
    const card = async () => (await listOpenPulls(test.db, orgId)).items[0]
    expect(await card()).toMatchObject({
      waitsFor: "Its checks are in. It goes on by itself when its turn comes.",
      needsYou: false,
      needsPerson: false,
    })
    await test.db.fixRun.update({
      where: { id: run.id },
      data: { ciState: "timed out" },
    })
    expect(await card()).toMatchObject({ needsYou: true, needsPerson: true })
  })

  it("links Kaido's to its issue and fix run, and shows who must act", async () => {
    const { app, repo, orgId } = await setup()
    const issue = await makeIssue(test.db, { appId: app.id })
    const run = await makeFixRun(test.db, {
      issueId: issue.id,
      repoId: repo.id,
      prNumber: 8,
      branch: "kaido/fix-1",
      state: "pr_for_human",
      sessionUrl: "https://fixer.example/s",
    })
    await stored(repo.id, [
      pull(8, { ...kaido, head: "kaido/fix-1" }),
      // The one into the target branch, labelled when the run gave up.
      pull(7, { ...kaido, head: "kaido/fix-1", labels: ["needs-human"] }),
      // Somebody else's fork may use the same branch name and label.
      pull(9, {
        head: "kaido/fix-1",
        ownBranch: false,
        labels: ["needs-human"],
      }),
    ])
    const { items } = await listOpenPulls(test.db, orgId)
    const linked = {
      openedBy: "kaido",
      needsPerson: true,
      issueNumber: issue.number,
      fixRun: {
        id: run.id,
        number: run.number,
        sessionUrl: "https://fixer.example/s",
      },
    }
    expect(items).toMatchObject([
      {
        number: 9,
        openedBy: "people",
        needsPerson: false,
        issueNumber: null,
        fixRun: null,
      },
      { number: 8, ...linked },
      { number: 7, ...linked },
    ])
  })

  it("says when a fix run merges it by itself", async () => {
    const { app, repo, orgId } = await setup()
    const issue = await makeIssue(test.db, { appId: app.id })
    const run = await makeFixRun(test.db, {
      issueId: issue.id,
      repoId: repo.id,
      state: "waiting_ci",
      strategy: "merge_dev",
      targetBranch: "main",
      prNumber: 1,
    })
    await stored(repo.id, [pull(1)])
    const list = async () => (await listOpenPulls(test.db, orgId)).items[0]
    expect(await list()).toMatchObject({
      ready: false,
      waitsFor: "Merges by itself once the checks are in",
      fixRun: { number: run.number, working: true, merges: true },
    })
    // Handed over: a person merges that one.
    await test.db.fixRun.update({
      where: { id: run.id },
      data: { state: "pr_open", strategy: "pr" },
    })
    expect(await list()).toMatchObject({
      ready: true,
      fixRun: { working: false, merges: false },
    })
  })

  it("puts what is ready first, and says what the others wait for", async () => {
    const { repo, orgId } = await setup()
    await test.db.repo.update({
      where: { id: repo.id },
      data: { requiredChecks: ["test"] },
    })
    const ran = ["test"]
    await stored(repo.id, [
      { ...pull(1, renovate), ran },
      { ...pull(2, { checks: "running" }), ran, pending: ["build"] },
      { ...pull(3), ran: ["preview"] },
      { ...pull(4), ran },
    ])
    const result = await listOpenPulls(test.db, orgId)
    expect(
      result.items.map((item) => [item.number, item.ready, item.waitsFor]),
    ).toEqual([
      [4, true, null],
      [1, true, null],
      [3, false, "Waits for checks that did not run: test"],
      [2, false, "Waits for build"],
    ])
    expect(result.ready).toBe(2)
    // All but the one whose check still runs, also when none is asked for.
    expect(result.needYou).toBe(3)
    const counted = await listOpenPulls(test.db, orgId, { limit: 0 })
    expect(counted).toMatchObject({ items: [], needYou: 3 })
  })

  it("shows one that was merged as merged, and does not count it", async () => {
    const { repo, orgId } = await setup()
    await stored(repo.id, [pull(1), pull(2)])
    await test.db.pullRun.create({
      data: {
        orgId,
        repoId: repo.id,
        prNumber: 1,
        title: "Change 1",
        headRef: "topic-1",
        baseRef: "main",
        startSha: "head-1",
        headSha: "head-1",
        trigger: "merge",
        merge: true,
        state: "merged",
      },
    })
    const result = await listOpenPulls(test.db, orgId)
    expect(result.items).toMatchObject([
      { number: 2, ready: true, merged: false },
      { number: 1, ready: false, merged: true, waitsFor: null },
    ])
    expect(result).toMatchObject({
      total: 1,
      ready: 1,
      needYou: 1,
      counts: { people: 1 },
    })
  })

  it("does not take a bot called like the App for Kaido", async () => {
    const { repo, orgId } = await setup()
    await stored(repo.id, [
      pull(1, { author: "kaido-test", isBot: false }),
      pull(2, { author: "kaido-test-2", isBot: true }),
    ])
    const { items } = await listOpenPulls(test.db, orgId)
    expect(items.map((item) => item.openedBy)).toEqual(["people", "bots"])
  })

  it("makes each link on the connection's own host", async () => {
    const { app, repo, orgId } = await setup()
    const connection = await makeConnection(test.db, {
      orgId,
      provider: "forgejo",
    })
    const other = await makeRepo(test.db, {
      appId: app.id,
      connectionId: connection.id,
      fullName: "acme/lib",
    })
    await stored(repo.id, [pull(1)])
    await stored(other.id, [pull(2)])
    const { items } = await listOpenPulls(test.db, orgId)
    expect(items.map((item) => item.url).sort()).toEqual([
      "https://forge.example/acme/lib/pulls/2",
      "https://github.com/acme/web/pull/1",
    ])
  })

  it("stays inside the organization", async () => {
    const mine = await setup()
    const theirs = await makeRepo(test.db)
    await stored(mine.repo.id, [pull(1)])
    await stored(theirs.id, [pull(2)])
    const result = await listOpenPulls(test.db, mine.orgId)
    expect(result.items.map((item) => item.number)).toEqual([1])
    expect(result.repositories.map((row) => row.id)).toEqual([mine.repo.id])
    const asked = await listOpenPulls(test.db, mine.orgId, {
      repoId: theirs.id,
    })
    expect(asked.items).toEqual([])
    expect(asked.unreadable).toEqual([])
  })

  it("filters by repository and opener, and pages", async () => {
    const { app, repo, orgId } = await setup()
    const other = await makeRepo(test.db, {
      appId: app.id,
      fullName: "acme/lib",
    })
    await stored(repo.id, [pull(1), pull(2, renovate), pull(3)])
    await stored(other.id, [pull(4)])
    const people = await listOpenPulls(test.db, orgId, {
      repoId: repo.id,
      openedBy: "people",
      limit: 1,
      offset: 1,
    })
    expect(people.items.map((item) => item.number)).toEqual([1])
    expect(people.total).toBe(2)
    expect(people.counts).toEqual({ kaido: 0, people: 2, bots: 1 })
  })

  it("lists exactly those that the badge counts, before it pages", async () => {
    const { app, repo, orgId } = await setup()
    const other = await makeRepo(test.db, {
      appId: app.id,
      fullName: "acme/lib",
    })
    const issue = await makeIssue(test.db, { appId: app.id })
    await makeFixRun(test.db, {
      issueId: issue.id,
      repoId: repo.id,
      state: "waiting_ci",
      strategy: "merge_dev",
      targetBranch: "main",
      prNumber: 6,
    })
    await stored(repo.id, [
      pull(1),
      pull(2, { checks: "failed" }),
      // Its checks go on, also where an old label asks for a person.
      pull(3, { ...kaido, checks: "running", labels: ["needs-human"] }),
      pull(4, { draft: true }),
      pull(5),
      pull(6, kaido),
      pull(7),
      pull(8, { ...renovate, conflicts: true }),
    ])
    await stored(other.id, [pull(9)])
    const run = (prNumber: number, state: "merging" | "merged") => ({
      orgId,
      repoId: repo.id,
      prNumber,
      title: `Change ${prNumber}`,
      headRef: `topic-${prNumber}`,
      baseRef: "main",
      startSha: `head-${prNumber}`,
      headSha: `head-${prNumber}`,
      trigger: "merge" as const,
      merge: true,
      state,
    })
    await test.db.pullRun.createMany({
      data: [run(5, "merging"), run(7, "merged")],
    })

    const badge = await listOpenPulls(test.db, orgId, { limit: 0 })
    const list = async (filter: object = {}) => {
      const { items, ...rest } = await listOpenPulls(test.db, orgId, {
        needsYou: true,
        ...filter,
      })
      return { ...rest, numbers: items.map((item) => item.number) }
    }
    const all = await list()
    expect(all).toMatchObject({
      // The conflicts of the last one are its bot's and the fixer's to solve.
      numbers: [9, 1, 2],
      total: badge.needYou,
      needYou: badge.needYou,
      ready: 2,
      counts: badge.counts,
    })
    expect(badge).toMatchObject({ total: 8, needYou: 3 })
    expect(await list({ offset: 1, limit: 2 })).toMatchObject({
      numbers: [1, 2],
      total: 3,
    })
    expect(await list({ repoId: repo.id, openedBy: "people" })).toMatchObject({
      numbers: [1, 2],
      total: 2,
    })

    const caller = { db: test.db, admin: await makeAdmin(test.db) }
    const result = await mcpCall(caller, "list_pull_requests", {
      needsYou: true,
      limit: 1,
    })
    expect(result.structuredContent).toMatchObject({
      pullRequests: [{ number: 9, needsYou: true }],
      total: 3,
      needYou: 3,
    })
  })

  it("says why a draft is one, also for one of another repository", async () => {
    const { app, repo, orgId } = await setup()
    const other = await makeRepo(test.db, {
      appId: app.id,
      fullName: "acme/lib",
    })
    const draft = (number: number, description: string | null) => ({
      ...pull(number, { draft: true }),
      description,
    })
    await stored(repo.id, [
      draft(1, "Pending acme/lib#7. Then update it."),
      draft(2, "TODO: write the tests."),
      draft(3, null),
      pull(4),
    ])
    await stored(other.id, [pull(7)])

    // The other repository counts also where only this one is listed.
    const { all } = await listOpenPulls(test.db, orgId, { repoId: repo.id })
    const row = (number: number) => all.find((one) => one.number === number)!
    expect(row(1)).toMatchObject({
      needsYou: false,
      state: { state: "waiting", reason: "dependency", says: "for lib #7" },
      waitsFor:
        "It is a draft that waits for lib #7, still open. Its description says: Pending acme/lib#7. Next: Update it.",
      draftWhy: { needs: [{ pull: { repoId: other.id, number: 7 } }] },
    })
    expect(row(2).state).toMatchObject({ reason: "author" })
    expect(row(3).state).toMatchObject({ reason: "draft" })
    expect(row(4).draftWhy).toBeNull()

    const caller = { db: test.db, admin: await makeAdmin(test.db) }
    const { structuredContent } = await mcpCall(caller, "list_pull_requests", {
      repoId: repo.id,
    })
    const told = (
      structuredContent as {
        pullRequests: { number: number; draftWhy: unknown }[]
      }
    ).pullRequests
    expect(told.find(({ number }) => number === 1)!.draftWhy).toEqual({
      by: "dependency",
      needs: [{ name: "lib #7", open: true }],
      next: "Update it.",
    })
  })

  it("shows what is known, and names what could not be read", async () => {
    const { app, repo, orgId } = await setup()
    const never = await makeRepo(test.db, {
      appId: app.id,
      fullName: "acme/new",
    })
    const broken = await makeRepo(test.db, {
      appId: app.id,
      fullName: "acme/broken",
    })
    await stored(repo.id, [pull(1)], {
      error: "GitHub could not be reached.",
    })
    await stored(broken.id, [], { readAt: null, error: "No access." })
    const result = await listOpenPulls(test.db, orgId)
    expect(result.items).toHaveLength(1)
    expect(result.unreadable).toEqual([
      { repo: "acme/broken", message: "No access.", readAt: null },
      {
        repo: "acme/web",
        message: "GitHub could not be reached.",
        readAt: day(20).toISOString(),
      },
    ])
    expect(result.notReadYet).toEqual([never.fullName])
  })

  it("leaves out what was just merged when asked, before it pages", async () => {
    const { app, repo, orgId } = await setup()
    const issue = await makeIssue(test.db, { appId: app.id })
    await makeFixRun(test.db, {
      issueId: issue.id,
      repoId: repo.id,
      prNumber: 9,
      state: "merged",
    })
    await stored(repo.id, [pull(9, kaido), pull(1)])
    const numbers = async (hideMerged: boolean) =>
      (await listOpenPulls(test.db, orgId, { hideMerged, limit: 1 })).items.map(
        (item) => item.number,
      )
    expect(await numbers(false)).toEqual([9])
    expect(await numbers(true)).toEqual([1])
  })

  it("is an MCP tool, with the words as the forge wrote them", async () => {
    const { repo } = await setup()
    const admin = await makeAdmin(test.db)
    await stored(repo.id, [pull(1, { title: "<img src=x> [a](http://x)" })])
    const result = await mcpCall({ db: test.db, admin }, "list_pull_requests")
    expect(result.structuredContent).toMatchObject({
      pullRequests: [{ title: "<img src=x> [a](http://x)", repo: "acme/web" }],
      total: 1,
    })
  })

  describe("for an agent", () => {
    const listed = async (orgId: string) => {
      const { slug } = await test.db.organization.findUniqueOrThrow({
        where: { id: orgId },
      })
      return mcpCall(
        { db: test.db, admin: await makeAdmin(test.db) },
        "list_pull_requests",
        { organization: slug },
      )
    }

    it("cuts a long opinion, and gives the list", async () => {
      const { repo, orgId } = await setup()
      await stored(repo.id, [pull(1), pull(2)])
      await test.db.pullOpinion.create({
        data: {
          repoId: repo.id,
          prNumber: 1,
          pending: false,
          headSha: "head-1",
          baseRef: "main",
          verdict: "close",
          summary: "x".repeat(420),
          madeAt: day(20),
          tries: 0,
        },
      })
      const result = await listed(orgId)
      expect(result.isError).toBeFalsy()
      expect(result.structuredContent).toMatchObject({
        pullRequests: [
          { number: 2 },
          {
            number: 1,
            ask: { summary: `${"x".repeat(399)}…` },
            opinion: { summary: "x".repeat(420) },
          },
        ],
        leftOut: [],
      })
    })

    it("leaves out and names one that does not fit", async () => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {})
      const { repo, orgId } = await setup()
      await stored(repo.id, [pull(1), pull(2)])
      await test.db.pullRun.create({
        data: {
          orgId,
          repoId: repo.id,
          prNumber: 1,
          title: "Change 1",
          headRef: "topic-1",
          baseRef: "main",
          startSha: "head-1",
          headSha: "head-1",
          trigger: "button",
          state: "blocked",
          blockedOn: PERMISSION.waits,
          timeline: [
            { at: day(20), event: "x", permission: { wants: 7, why: null } },
          ],
        },
      })
      const { structuredContent } = await listed(orgId)
      expect(structuredContent).toMatchObject({
        pullRequests: [{ number: 2 }],
        total: 2,
        leftOut: [
          {
            name: "acme/web#1",
            problem: expect.stringContaining("fixer.permission.wants"),
          },
        ],
      })
      expect(log).toHaveBeenCalledWith(
        expect.stringContaining("left out"),
        expect.objectContaining({ tool: "list_pull_requests" }),
      )
      // The screen checks nothing, so it still shows it.
      expect((await listOpenPulls(test.db, orgId)).items).toHaveLength(2)
      log.mockRestore()
    })
  })
})
