import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import type { ForgeCommit } from "@/lib/core/contracts/forge"
import { timelineOf } from "@/lib/core/fix/store"
import { createTestDb, type TestDb } from "@/test/db"
import { resetOverrides, useFakes } from "@/test/fakes"
import { ciCheck, pullBench } from "@/test/pulls"

import { requestMerge } from "./merge"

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

const BOT = "renovate[bot]"
const HEAD = "renovate/ws-8.x"
const NEW = "sha:rebased"
const REBASED = "Rebased by its bot, still to be merged"

const byBot = (sha: string, bot = BOT): ForgeCommit => ({
  sha,
  author: bot,
  committer: "web-flow",
  verified: true,
  message: "Update ws",
})
const byKim: ForgeCommit = { ...byBot("kim"), author: "kim", committer: "kim" }

/** An update by a bot that a person wants merged. */
async function asked(
  pull: Parameters<typeof bench.open>[2] = {},
  fix = false,
  data: Parameters<typeof bench.repo>[0] = {},
) {
  const repo = await bench.repo(data)
  const open = bench.open(repo.fullName, 1, {
    author: BOT,
    title: "Update ws to v8.1.0",
    head: HEAD,
    checks: [ciCheck("pending")],
    ...pull,
  })
  const result = await requestMerge(test.db, {
    orgId: repo.orgId,
    repoId: repo.id,
    number: 1,
    head: `sha:${HEAD}`,
    base: "main",
    fix,
    acceptNoChecks: false,
    by: "Kim",
    mcp: false,
    now: bench.now(),
  })
  expect(result.ok).toBe(true)
  await bench.pass()
  return { repo, open }
}

function rebase(
  repo: Repo,
  {
    sha = NEW,
    by = BOT,
    commits = [byBot(sha)],
    files = ["src/index.ts"],
    checks = [ciCheck("passed")],
  }: {
    sha?: string
    by?: string | null
    commits?: ForgeCommit[] | null
    files?: string[]
    checks?: ReturnType<typeof ciCheck>[]
  } = {},
) {
  const { forge } = fakes
  const at = `${repo.fullName}:`
  forge.heads.set(`${at}${HEAD}`, sha)
  forge.commits.set(`${at}main...${sha}`, commits)
  forge.diffs.set(`${at}main...${sha.replace("sha:", "")}`, {
    files,
    additions: 1,
    deletions: 1,
  })
  forge.checks.set(sha, checks)
  if (by) forge.pushers.set(`${at}${HEAD}`, by)
  else forge.pushers.delete(`${at}${HEAD}`)
}

const merges = () => bench.calls("mergePullRequest")
const events = async (repo: Repo) =>
  timelineOf(await bench.run(repo.id)).map((entry) => entry.event)

async function stops(repo: Repo, why = "Somebody else pushed") {
  await bench.pass()
  await bench.pass(3)
  const run = await bench.run(repo.id)
  expect(run.state).toBe("stopped")
  expect(run.outcome).toContain("Not merged.")
  expect(run.outcome).toContain(why)
  expect(merges()).toEqual([])
}

describe("a bot that rebases an update somebody wants merged", () => {
  it.each([BOT, "dependabot[bot]"])(
    "does not cancel the merge: %s",
    async (bot) => {
      const { repo } = await asked({ author: bot })
      rebase(repo, {
        by: bot,
        commits: [byBot(NEW, bot)],
        checks: [ciCheck("pending")],
      })
      await bench.pass()
      const run = await bench.run(repo.id)
      expect(run).toMatchObject({ state: "checking", merge: true })
      expect(timelineOf(run).at(-1)).toMatchObject({
        event: REBASED,
        detail: `${bot} moved it to sha:reb.`,
      })
      // Its checks count again, on the new commit.
      await bench.pass(5)
      expect(merges()).toEqual([])
      fakes.forge.checks.set(NEW, [ciCheck("passed")])
      await bench.pass()
      expect(merges()).toMatchObject([{ args: [1, NEW, {}] }])
      expect((await bench.run(repo.id)).state).toBe("merged")
    },
  )

  it("holds through one rebase after the other", async () => {
    const { repo } = await asked()
    rebase(repo, { checks: [ciCheck("pending")] })
    await bench.pass()
    rebase(repo, { sha: "sha:again" })
    await bench.pass()
    await bench.pass(3)
    expect(merges()).toMatchObject([{ args: [1, "sha:again", {}] }])
    expect((await events(repo)).filter((row) => row === REBASED)).toHaveLength(
      2,
    )
  })

  it("waits for a check that ran on the commit they saw", async () => {
    const { repo } = await asked({
      checks: [ciCheck("passed", "e2e"), ciCheck("pending")],
    })
    rebase(repo)
    await bench.pass()
    await bench.pass(5)
    expect((await bench.run(repo.id)).awaits).toMatchObject({ names: ["e2e"] })
    expect(merges()).toEqual([])
  })

  it("waits for what the bot still held back", async () => {
    const age = "renovate/stability-days"
    const { repo } = await asked({
      checks: [ciCheck("passed"), ciCheck("pending", age)],
    })
    rebase(repo)
    await bench.pass()
    await bench.pass(5)
    expect((await bench.run(repo.id)).state).toBe("checking")
    fakes.forge.checks.set(NEW, [ciCheck("passed"), ciCheck("passed", age)])
    await bench.pass()
    expect(merges()).toHaveLength(1)
  })

  it("ends a merge by a verdict, which was for the old head", async () => {
    const { repo } = await asked()
    await test.db.pullRun.updateMany({ data: { mergeBy: null } })
    rebase(repo)
    await stops(repo)
    expect(await events(repo)).not.toContain(REBASED)
  })

  it("may leave out files", async () => {
    const { repo } = await asked()
    fakes.forge.diffs.set(`${repo.fullName}:main...${HEAD}`, {
      files: ["package.json", "pnpm-lock.yaml"],
      additions: 1,
      deletions: 1,
    })
    rebase(repo, { files: ["pnpm-lock.yaml"] })
    await bench.pass()
    await bench.pass(3)
    expect(merges()).toHaveLength(1)
  })

  it("waits where the forge does not say yet who pushed", async () => {
    const { repo } = await asked()
    rebase(repo, { by: null })
    await bench.pass()
    expect((await bench.run(repo.id)).state).toBe("checking")
    rebase(repo)
    await bench.pass()
    await bench.pass(3)
    expect(merges()).toHaveLength(1)
  })
})

describe("what still stops the merge", () => {
  it.each<[string, Parameters<typeof rebase>[1]]>([
    ["a person's push of the bot's commits", { by: "kim" }],
    ["another bot's push", { by: "dependabot[bot]" }],
    ["a person's commit among them", { commits: [byKim, byBot(NEW)] }],
    ["another bot's commit", { commits: [byBot(NEW, "dependabot[bot]")] }],
    [
      "a commit that only claims to be the bot's",
      { commits: [{ ...byBot(NEW), verified: false }] },
    ],
    [
      "one of the bot's that a person committed",
      { commits: [{ ...byBot(NEW), committer: "kim" }] },
    ],
    ["commits that cannot be read", { commits: null }],
    ["no commit at all", { commits: [] }],
    ["one more file", { files: ["src/index.ts", "src/other.ts"] }],
  ])("%s", async (_, change) => {
    const { repo } = await asked()
    rebase(repo, change)
    await stops(repo)
  })

  it.each(["sam", "renovate", "my-renovate[bot]"])(
    "a pull request that %s opened",
    async (author) => {
      const { repo } = await asked({ author })
      rebase(repo, { by: author, commits: [byBot(NEW, author)] })
      await stops(repo)
    },
  )

  it("another version in the title", async () => {
    const { repo, open } = await asked()
    open.title = "Update ws to v8.2.0"
    rebase(repo)
    await stops(repo)
  })

  it("a title that follows a moment after the push", async () => {
    const { repo, open } = await asked({}, false, { requiredChecks: ["test"] })
    rebase(repo)
    await bench.pass()
    // Green at once, but not merged at once.
    await bench.pass()
    expect(merges()).toEqual([])
    open.title = "Update ws to v8.2.0"
    await stops(repo, "another update")
  })

  it("another base", async () => {
    const { repo, open } = await asked()
    open.base = "dev"
    rebase(repo)
    await stops(repo, "base branch changed")
  })

  it("another branch", async () => {
    const { repo, open } = await asked()
    rebase(repo)
    open.head = "renovate/other"
    fakes.forge.branches.add(`${repo.fullName}:renovate/other`)
    await stops(repo)
  })
})

describe.each([
  [".github/workflows/ci.yml", { mergeWorkflows: true }, { workflows: true }],
  ["infra/main.tf", { protectedPaths: ["infra/**"] }, {}],
])("a rebase of a change to a protected file: %s", (FILE, data, options) => {
  const change = (version: string, line = 10, near = "  test:") => [
    {
      path: FILE,
      patch: `@@ -${line},3 +${line},3 @@ jobs:\n ${near}\n-uses: a/b@v1\n+uses: a/b@${version}`,
    },
  ]
  type Changes = { path: string; patch: string | null }[]

  /** What they saw, and what the bot has there after its rebase. */
  async function rebased(before: Changes, after: Changes) {
    const { repo } = await asked({}, false, data)
    const { forge } = fakes
    const diff = (changes: Changes) => ({
      files: [FILE],
      additions: 1,
      deletions: 1,
      changes,
    })
    rebase(repo, { files: [FILE] })
    forge.diffs.set(`${repo.fullName}:main...${HEAD}`, diff(before))
    forge.diffs.set(`${repo.fullName}:main...rebased`, diff(after))
    forge.patches.set(`${repo.fullName}#1`, after)
    return repo
  }

  it("merges where only its place in the file is another", async () => {
    await rebased(change("v2"), change("v2", 14))
    await bench.pass()
    await bench.pass(3)
    expect(merges()).toMatchObject([{ args: [1, NEW, options] }])
  })

  it.each<[string, Changes, Changes]>([
    ["other content", change("v2"), change("v3")],
    ["other lines around it", change("v2"), change("v2", 10, "  release:")],
    [
      "content that cannot be read",
      [{ path: FILE, patch: null }],
      [{ path: FILE, patch: null }],
    ],
  ])("takes a new press for %s", async (_, before, after) => {
    const repo = await rebased(before, after)
    await stops(repo, `another change to ${FILE} than`)
    const again = await requestMerge(test.db, {
      orgId: repo.orgId,
      repoId: repo.id,
      number: 1,
      head: NEW,
      base: "main",
      fix: false,
      acceptNoChecks: false,
      by: "Kim",
      mcp: false,
      now: bench.now(),
    })
    expect(again.ok).toBe(true)
    await bench.pass()
    await bench.pass(3)
    expect(merges()).toHaveLength(1)
  })
})

describe("a rebase while the fixer is at it", () => {
  const red = { checks: [ciCheck("failed")] }

  it("starts again where its commits are gone", async () => {
    const { repo } = await asked(red, true)
    await bench.push(repo.id, {
      files: [".github/workflows/ci.yml"],
      checks: [ciCheck("pending")],
    })
    await bench.pass()
    expect((await bench.run(repo.id)).protectedFiles).toHaveLength(1)
    rebase(repo, red)
    await bench.pass()
    const run = await bench.run(repo.id)
    expect(run).toMatchObject({ headSha: NEW, protectedFiles: [] })
    expect(timelineOf(run).at(-1)?.detail).toContain("starts again")
    // The same failure as before its commits: no second try that failed.
    await bench.pass()
    await bench.pass()
    expect(bench.sessions()).toHaveLength(2)
    const { sha } = await bench.push(repo.id)
    await bench.pass()
    await bench.pass(3)
    expect(merges()).toMatchObject([{ args: [1, sha, {}] }])
  })

  it("keeps its commits where they are still there", async () => {
    const { repo } = await asked(red, true)
    const { sha } = await bench.push(repo.id, {
      files: ["src/sync.ts"],
      checks: [ciCheck("pending")],
    })
    await bench.pass()
    const own = { ...byBot(sha), author: "claude", committer: "claude" }
    rebase(repo, { commits: [own, byBot(NEW)], files: ["src/sync.ts"] })
    await bench.pass()
    const run = await bench.run(repo.id)
    expect(timelineOf(run).at(-1)?.detail).not.toContain("starts again")
    await bench.pass(3)
    expect(merges()).toMatchObject([{ args: [1, NEW, {}] }])
  })

  it("stops at a session's commit that is not from this run", async () => {
    const { repo } = await asked(red, true)
    await bench.push(repo.id, { checks: [ciCheck("pending")] })
    await bench.pass()
    const own = { ...byBot("x"), author: "claude", committer: "claude" }
    rebase(repo, { commits: [own, byBot(NEW)] })
    await stops(repo)
  })

  it("puts a session away that works on the old commits", async () => {
    const { repo } = await asked(red, true)
    const [session] = bench.sessions()
    await bench.push(repo.id)
    rebase(repo, red)
    await bench.pass()
    expect(bench.calls("advanceBranch")).toEqual([])
    expect((await bench.run(repo.id)).headSha).toBe(NEW)
    expect(session!.archived).toBe(true)
    await bench.pass()
    await bench.pass()
    expect(bench.sessions()).toHaveLength(2)
  })

  it("goes on at the new commit where it is still in the queue", async () => {
    const { repo } = await asked({
      checks: [ciCheck("passed")],
      mergeable: null,
    })
    await test.db.pullRun.updateMany({
      data: { state: "queued", checkingAt: null },
    })
    rebase(repo)
    await bench.pass()
    expect(await bench.run(repo.id)).toMatchObject({
      state: "checking",
      headSha: NEW,
    })
  })

  it("stops a run that nobody asked to merge", async () => {
    const { repo } = await asked(red, true)
    await test.db.pullRun.updateMany({ data: { merge: false } })
    await bench.push(repo.id)
    rebase(repo)
    await bench.pass()
    expect((await bench.run(repo.id)).state).toBe("stopped")
  })
})
