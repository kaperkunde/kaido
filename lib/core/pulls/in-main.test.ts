import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { parseGithubEvent } from "@/lib/core/forge/github/events"
import type { FixState } from "@/lib/generated/prisma/enums"
import { IN_MAIN } from "@/lib/strings/pulls"
import { createTestDb, type TestDb } from "@/test/db"
import { makeAdmin, makeFixRun, makeIssue } from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"
import { mcpCall } from "@/test/mcp"
import { ciCheck, pullBench } from "@/test/pulls"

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

/** One into an older branch, seen open while main did not have it. */
async function opened(
  pull: Parameters<typeof bench.open>[2] = {},
  data: Parameters<typeof bench.repo>[0] = {},
) {
  const repo = await bench.repo(data)
  fakes.forge.branches.add(`${repo.fullName}:main`)
  const open = bench.open(repo.fullName, 1, { base: "old", ...pull })
  await read(repo)
  return { repo, open }
}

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
      const { repo, open } = await opened()
      const now = await fixing(repo, state)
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

  it("settles a fix run's own also where it was never seen before", async () => {
    const repo = await bench.repo()
    fakes.forge.branches.add(`${repo.fullName}:main`)
    const open = bench.open(repo.fullName, 1, { base: "old" })
    const now = await fixing(repo, "pr_for_human")
    pushed(repo, "topic-1")
    await read(repo)
    expect(open.state).toBe("closed")
    expect((await now()).issue.closeReason).toBe("fixed")
  })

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
    const { repo, open } = await opened()
    const now = await fixing(repo, "pr_open")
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

  it("leaves a release branch that was cut from main", async () => {
    const repo = await bench.repo()
    fakes.forge.branches.add(`${repo.fullName}:main`)
    const open = bench.open(repo.fullName, 1, {
      base: "production",
      head: "release",
    })
    pushed(repo, "release")
    await read(repo)
    await read(repo)
    expect(open.state).toBe("open")
  })

  it("leaves a branch that others go into, and one opened again", async () => {
    const { repo, open } = await opened({ head: "dev" }, { baseBranch: "dev" })
    const again = bench.open(repo.fullName, 2, { base: "old", reopened: true })
    await read(repo)
    pushed(repo, "dev")
    pushed(repo, "topic-2")
    await read(repo)
    expect([open.state, again.state]).toEqual(["open", "open"])
    expect(bench.calls("closePullRequest")).toEqual([])
  })

  it("tries the close again after the forge refused it", async () => {
    const { repo, open } = await opened()
    pushed(repo, "topic-1")
    const { closePullRequest } = fakes.forge
    fakes.forge.closePullRequest = async () => ({
      ok: false,
      code: "UNAVAILABLE",
      message: "Down.",
    })
    expect((await read(repo)).items).toMatchObject([{ number: 1 }])
    expect(fakes.forge.comments).toEqual([])
    fakes.forge.closePullRequest = closePullRequest
    await read(repo)
    expect(open.state).toBe("closed")
    expect(fakes.forge.comments).toHaveLength(1)
  })

  it("is not looked up again until main or its head moves", async () => {
    const { repo } = await opened()
    await read(repo)
    expect(bench.calls("commitsSince")).toHaveLength(1)
    pushed(repo, "topic-1", 1)
    await read(repo)
    expect(bench.calls("commitsSince")).toHaveLength(2)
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
