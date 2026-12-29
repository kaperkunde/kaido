import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { pullRequestMerged } from "@/lib/core/fix/hooks"
import { parseGithubEvent } from "@/lib/core/forge/github/events"
import type { FixState } from "@/lib/generated/prisma/enums"
import { IN_MAIN } from "@/lib/strings/pulls"
import { createTestDb, type TestDb } from "@/test/db"
import { makeAdmin, makeFixRun, makeIssue } from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"
import { mcpCall } from "@/test/mcp"
import { ciCheck, pullBench } from "@/test/pulls"

import { listOpenPulls } from "./list"
import { requestMerge } from "./merge"
import { tick as readPulls } from "./read"

let test: TestDb
let fakes: ReturnType<typeof useFakes>
const bench = pullBench(
  () => test,
  () => fakes,
)

beforeAll(async () => {
  test = await createTestDb()
})
afterAll(() => test.close())
beforeEach(async () => {
  resetOverrides()
  fakes = useFakes()
  bench.reset()
  await test.db.organization.deleteMany()
  await test.pg.exec("DELETE FROM queue.jobs")
})

type Repo = Awaited<ReturnType<typeof bench.repo>>

const COMMIT = {
  sha: "c1",
  author: "sam",
  committer: "sam",
  verified: true,
  message: "More",
}

async function read(repo: Repo) {
  await test.db.pullRequestSnapshot.updateMany({ data: { triedAt: null } })
  await readPulls(test.db, bench.now())
  return test.db.pullRequestSnapshot.findUniqueOrThrow({
    where: { repoId: repo.id },
  })
}

/** Somebody pushes to main; `left`: what of the branch is not in it. */
function pushed(repo: Repo, branch: string, left = 0) {
  const { forge } = fakes
  forge.heads.set(`${repo.fullName}:main`, `main-${branch}-${left}`)
  forge.commits.set(
    `${repo.fullName}:main...sha:${branch}`,
    Array.from({ length: left }, () => COMMIT),
  )
}

const FIX = { path: "src/sync.ts", patch: "@@ -1 +1 @@\n-old line\n+new line" }

/** A repository whose fixes go into "old", all of which main has. */
async function overtaken(data: Parameters<typeof bench.repo>[0] = {}) {
  const repo = await bench.repo({
    fixingEnabled: true,
    baseBranch: "old",
    ...data,
  })
  const { forge } = fakes
  forge.branches.add(`${repo.fullName}:main`)
  forge.commits.set(`${repo.fullName}:main...old`, [])
  forge.patches.set(`${repo.fullName}#1`, [FIX])
  return repo
}

/** The fixer's, into that branch, seen open while main did not have it. */
async function opened(
  pull: Parameters<typeof bench.open>[2] = {},
  {
    state = "pr_for_human",
    ...data
  }: { state?: FixState } & Parameters<typeof bench.repo>[0] = {},
) {
  const repo = await overtaken(data)
  const open = bench.open(repo.fullName, 1, {
    base: "old",
    author: "kaido-test",
    isBot: true,
    ...pull,
  })
  const now = await fixing(repo, state)
  await read(repo)
  return { repo, open, now }
}

/** What the card says of one that main has. */
const noteOf = async (repo: Repo) =>
  (await listOpenPulls(test.db, repo.orgId)).items[0]?.inMain

async function fixing(repo: Repo, state: FixState, sessionId?: string) {
  const { appId } = await test.db.appRepo.findFirstOrThrow({
    where: { repoId: repo.id },
  })
  const issue = await makeIssue(test.db, { appId, status: "fix_running" })
  const run = await makeFixRun(test.db, {
    issueId: issue.id,
    repoId: repo.id,
    state,
    prNumber: 1,
    prUrl: "https://forge.example/1",
    branch: "topic-1",
    targetBranch: "old",
    sessionId,
  })
  const now = async () => ({
    issue: await test.db.issue.findUniqueOrThrow({ where: { id: issue.id } }),
    run: await test.db.fixRun.findUniqueOrThrow({ where: { id: run.id } }),
  })
  return now
}

const press = (repo: Repo) =>
  requestMerge(test.db, {
    orgId: repo.orgId,
    repoId: repo.id,
    number: 1,
    head: "sha:topic-1",
    base: "old",
    fix: true,
    acceptNoChecks: false,
    by: "Kim",
    mcp: false,
    now: bench.now(),
  })

describe("a pull request into another branch", () => {
  it("is closed with a comment once main has its head", async () => {
    const { repo, open } = await opened()
    pushed(repo, "topic-1")
    expect((await read(repo)).items).toEqual([])
    expect(open).toMatchObject({ state: "closed", merged: false })
    expect(fakes.forge.comments).toEqual([
      { repo: repo.fullName, number: 1, body: IN_MAIN.comment },
    ])
  })

  it.each(["waiting_ci", "pr_for_human", "pr_open", "paused"] as const)(
    "counts its issue as fixed, with its fix run at %s",
    async (state) => {
      const { repo, open, now } = await opened({}, { state })
      pushed(repo, "topic-1")
      await read(repo)
      expect(open.state).toBe("closed")
      expect(await now()).toMatchObject({
        issue: { status: "closed", closeReason: "fixed" },
        run: { state: "merged", outcome: "Already in main." },
      })
      // Nothing takes the close for a no afterwards.
      await bench.pass(15)
      expect((await now()).run.state).toBe("merged")
    },
  )

  it("ends the merge that waits for its checks", async () => {
    const { repo, open } = await opened({ checks: [ciCheck("pending")] })
    await press(repo)
    await bench.pass()
    expect((await bench.run(repo.id)).state).toBe("checking")
    pushed(repo, "topic-1")
    await read(repo)
    expect(await bench.run(repo.id)).toMatchObject({
      state: "merged",
      outcome: "Already in main.",
      activeKey: null,
    })
    expect(open.state).toBe("closed")
    await bench.pass()
    expect(bench.calls("mergePullRequest")).toEqual([])
  })

  it("stops the fixer's session on it", async () => {
    const { repo } = await opened()
    await press(repo)
    await bench.pass()
    expect((await bench.run(repo.id)).state).toBe("running")
    pushed(repo, "topic-1")
    await read(repo)
    expect((await bench.run(repo.id)).state).toBe("merged")
    expect(bench.sessions()).toMatchObject([{ archived: true }])
  })

  it("stays open while only a part of it is in main", async () => {
    const { repo, open, now } = await opened({}, { state: "pr_open" })
    pushed(repo, "topic-1", 1)
    expect((await read(repo)).items).toMatchObject([{ number: 1 }])
    expect(open.state).toBe("open")
    expect(await now()).toMatchObject({
      issue: { status: "fix_running" },
      run: { state: "pr_open" },
    })
    // The rest follows.
    pushed(repo, "topic-1")
    await read(repo)
    expect(open.state).toBe("closed")
  })

  it("stays open where a commit was added since the list was read", async () => {
    const { repo, open } = await opened()
    pushed(repo, "topic-1")
    const { getBranch } = fakes.forge
    fakes.forge.getBranch = async (name, branch) => {
      if (branch === "topic-1") {
        fakes.forge.heads.set(`${repo.fullName}:topic-1`, "newer")
      }
      return getBranch(name, branch)
    }
    await read(repo)
    expect(open.state).toBe("open")
  })

  it("leaves one whose own commits were never seen, as a release branch", async () => {
    const repo = await overtaken()
    const open = bench.open(repo.fullName, 1, { base: "old", isBot: true })
    await fixing(repo, "pr_for_human")
    pushed(repo, "topic-1")
    await read(repo)
    await read(repo)
    expect(open.state).toBe("open")
    expect(await noteOf(repo)).toBe(IN_MAIN.note("main", "old"))
  })

  it("leaves a branch that was reset to main", async () => {
    const { repo, open, now } = await opened()
    fakes.forge.heads.set(`${repo.fullName}:main`, "m2")
    fakes.forge.heads.set(`${repo.fullName}:topic-1`, "m2")
    await read(repo)
    await read(repo)
    expect(open.state).toBe("open")
    expect((await now()).run.state).toBe("pr_for_human")
  })

  it.each<[string, Parameters<typeof opened>[0]]>([
    ["into a branch that is not the fix setup's", { base: "production" }],
    ["that a person opened", { isBot: false, author: "sam" }],
    ["from a fork", { ownBranch: false }],
    ["that is a draft", { draft: true }],
  ])("only says so on the card of one %s", async (_, pull) => {
    const { repo, open, now } = await opened(pull)
    const { base } = open
    fakes.forge.commits.set(`${repo.fullName}:main...${base}`, [])
    expect(await noteOf(repo)).toBeNull()
    pushed(repo, "topic-1")
    await read(repo)
    expect(open.state).toBe("open")
    expect(await noteOf(repo)).toBe(IN_MAIN.note("main", base))
    expect((await now()).run.state).toBe("pr_for_human")
    expect(bench.calls("closePullRequest")).toEqual([])
  })

  it("leaves another bot's", async () => {
    const repo = await overtaken()
    const open = bench.open(repo.fullName, 1, { base: "old", isBot: true })
    await read(repo)
    pushed(repo, "topic-1")
    await read(repo)
    expect(open.state).toBe("open")
  })

  it("leaves one into a branch that has work main lacks", async () => {
    const { repo, open } = await opened()
    fakes.forge.commits.set(`${repo.fullName}:main...old`, [COMMIT])
    pushed(repo, "topic-1")
    await read(repo)
    expect(open.state).toBe("open")
  })

  it.each<[string, string | null, "open" | "closed"]>([
    ["reverted it", "@@ -1 +1 @@\n-new line\n+old line", "open"],
    ["took a part of it out", "@@ -1 +0,0 @@\n-new line", "open"],
    ["did what the forge does not show", null, "open"],
    ["went on elsewhere in the file", "@@ -9 +9 @@\n-a\n+b", "closed"],
  ])("compares the files where main %s", async (_, patch, state) => {
    const { repo, open } = await opened()
    pushed(repo, "topic-1")
    fakes.forge.diffs.set(`${repo.fullName}:topic-1...main`, {
      files: [FIX.path],
      additions: 1,
      deletions: 1,
      changes: [{ path: FIX.path, patch }],
    })
    await read(repo)
    expect(open.state).toBe(state)
  })

  it("leaves a branch that others go into", async () => {
    const { repo, open } = await opened(
      { head: "dev" },
      { targetBranch: "dev" },
    )
    pushed(repo, "dev")
    await read(repo)
    expect(open.state).toBe("open")
  })

  it("tries the close again after the forge refused it", async () => {
    const { repo, open, now } = await opened()
    pushed(repo, "topic-1")
    const { closePullRequest } = fakes.forge
    fakes.forge.closePullRequest = async () => ({
      ok: false,
      code: "UNAVAILABLE",
      message: "Down.",
    })
    expect((await read(repo)).items).toMatchObject([{ number: 1 }])
    expect(fakes.forge.comments).toEqual([])
    // Not fixed while it is open.
    expect(await now()).toMatchObject({
      issue: { status: "fix_running" },
      run: { state: "pr_for_human" },
    })
    fakes.forge.closePullRequest = closePullRequest
    await read(repo)
    expect((await now()).issue.closeReason).toBe("fixed")
    expect(open.state).toBe("closed")
    expect(fakes.forge.comments).toHaveLength(1)
  })

  it("counts it also where a pass sees it closed first", async () => {
    const { repo, now } = await opened({}, { state: "pr_open" })
    pushed(repo, "topic-1")
    const { closePullRequest } = fakes.forge
    fakes.forge.closePullRequest = async (name, number) => {
      const closed = await closePullRequest(name, number)
      await bench.pass(15)
      expect((await now()).run.state).toBe("cancelled")
      return closed
    }
    await read(repo)
    expect(await now()).toMatchObject({
      issue: { status: "closed", closeReason: "fixed" },
      run: { state: "merged" },
    })
  })

  it.each([
    ["pr_for_human", "pr_for_human", "fix_running"],
    ["pr_open", "pr_open", "fix_running"],
    ["waiting_ci", "branch_pushed", "fix_running"],
    ["paused", "branch_pushed", "fix_running"],
  ] as const)(
    "takes a run at %s back once it is opened again",
    async (state, back, status) => {
      const { repo, open, now } = await opened({}, { state })
      await test.db.fixRun.updateMany({ data: { outcome: "Look at it." } })
      pushed(repo, "topic-1")
      await read(repo)
      expect((await now()).issue.status).toBe("closed")
      Object.assign(open, { state: "open", reopened: true })
      await read(repo)
      expect(await now()).toMatchObject({
        issue: { status, closeReason: null, closedAt: null },
        run: {
          state: back,
          outcome: back === "branch_pushed" ? null : "Look at it.",
        },
      })
      // It is left open, and a merge counts again.
      await read(repo)
      expect(open.state).toBe("open")
      await pullRequestMerged(test.db, { repoId: repo.id, prNumber: 1 })
      expect((await now()).issue).toMatchObject({
        status: "closed",
        closeReason: "fixed",
      })
    },
  )

  it("is on the list again after that, its merge over", async () => {
    const { repo, open } = await opened({ checks: [ciCheck("pending")] })
    await press(repo)
    await bench.pass()
    pushed(repo, "topic-1")
    await read(repo)
    expect((await bench.run(repo.id)).state).toBe("merged")
    Object.assign(open, { state: "open", reopened: true })
    await read(repo)
    expect((await bench.run(repo.id)).state).toBe("cancelled")
    const { items } = await listOpenPulls(test.db, repo.orgId)
    expect(items).toMatchObject([{ number: 1, merged: false }])
  })

  it("leaves an issue closed that was closed before", async () => {
    const { repo, open, now } = await opened()
    await test.db.issue.updateMany({
      data: { status: "closed", closeReason: "fixed" },
    })
    pushed(repo, "topic-1")
    await read(repo)
    Object.assign(open, { state: "open", reopened: true })
    await read(repo)
    expect(await now()).toMatchObject({
      issue: { status: "closed" },
      run: { state: "pr_for_human" },
    })
  })

  it("is not looked up again until main or its head moves", async () => {
    const { repo } = await opened()
    const looked = () =>
      bench
        .calls("commitsSince")
        .filter(({ args }) => args[1] === "sha:topic-1")
    await read(repo)
    expect(looked()).toHaveLength(1)
    pushed(repo, "topic-1", 1)
    await read(repo)
    expect(looked()).toHaveLength(2)
  })
})

describe("a branch of the fix setup", () => {
  const setup = async (repo: Repo) => {
    const admin = await makeAdmin(test.db)
    const org = await test.db.organization.findUniqueOrThrow({
      where: { id: repo.orgId },
    })
    return mcpCall({ db: test.db, admin }, "get_fix_setup", {
      organization: org.slug,
      repoId: repo.id,
    })
  }

  it("is named once main holds it and has more", async () => {
    const repo = await bench.repo({ fixingEnabled: true, baseBranch: "old" })
    const { forge } = fakes
    forge.branches.add(`${repo.fullName}:main`)
    expect((await read(repo)).overtaken).toEqual([])

    forge.commits.set(`${repo.fullName}:main...old`, [])
    // Just released: main has nothing that it lacks.
    const same = { files: [], additions: 0, deletions: 0 }
    forge.diffs.set(`${repo.fullName}:old...main`, same)
    expect((await read(repo)).overtaken).toEqual([])

    forge.diffs.delete(`${repo.fullName}:old...main`)
    expect((await read(repo)).overtaken).toEqual(["old"])
    expect(JSON.stringify(await setup(repo))).toContain('"branches":["old"]')

    // Gone at once when the setup changes, before the next read.
    await test.db.repo.update({
      where: { id: repo.id },
      data: { baseBranch: "main" },
    })
    expect(JSON.stringify(await setup(repo))).not.toContain('["old"]')
  })
})

it("hears of a push to the default branch alone", () => {
  const event = (ref: string) =>
    parseGithubEvent(
      new Headers({ "x-github-event": "push", "x-github-delivery": "d1" }),
      { ref, repository: { full_name: "acme/web", default_branch: "trunk" } },
    )
  expect(event("refs/heads/trunk")).toMatchObject({ type: "main_pushed" })
  expect(event("refs/heads/topic")).toBeNull()
  expect(event("refs/tags/trunk")).toBeNull()
})
