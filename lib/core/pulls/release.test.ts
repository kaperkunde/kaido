import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import type { ForgeFileChange } from "@/lib/core/contracts/forge"
import { timelineOf } from "@/lib/core/fix/store"
import { PULL_RUN } from "@/lib/strings/pulls"
import { createTestDb, type TestDb } from "@/test/db"
import { resetOverrides, useFakes } from "@/test/fakes"
import { ciCheck, pullBench } from "@/test/pulls"

import { listOpenPulls } from "./list"
import { tick as readPulls } from "./read"
import { onlyReleases } from "./release"

const pkg = (path: string, ...lines: string[]): ForgeFileChange => ({
  path,
  patch: ["@@ -1,5 +1,5 @@", " {", ...lines].join("\n"),
})
const KIT = pkg(
  "packages/kit/package.json",
  '   "name": "@acme/kit",',
  '-  "version": "1.0.0",',
  '+  "version": "1.1.0",',
)
const NOTES = {
  path: "packages/kit/CHANGELOG.md",
  patch: "@@ -1 +1,3 @@\n+## 1.1.0",
}
const USED = {
  path: ".changeset/calm-cats.md",
  patch: "@@ -1,2 +0,0 @@\n----\n-Adds a thing.",
}
const RELEASE = [KIT, NOTES, USED]

describe("what only releases", () => {
  it("is versions, notes and used change files", () => {
    expect(onlyReleases(RELEASE)).toBe(true)
    const app = (range: string) =>
      pkg(
        "packages/app/package.json",
        '-    "@acme/kit": "^1.0.0"',
        `+    "@acme/kit": "${range}"`,
      )
    expect(onlyReleases([...RELEASE, app("^1.1.0")])).toBe(true)
    expect(onlyReleases([...RELEASE, app("^9.9.9")])).toBe(false)
  })

  it.each<[string, ForgeFileChange[]]>([
    ["nothing", []],
    ["only notes", [NOTES]],
    ["code", [...RELEASE, { path: "src/a.ts", patch: "@@ -1 +1 @@\n+a" }]],
    ["a new change file", [KIT, { ...USED, patch: "@@ -0,0 +1 @@\n+Adds." }]],
    ["a file that cannot be seen", [KIT, { ...USED, patch: null }]],
    ["a moved file", [KIT, { ...NOTES, from: "src/a.ts" }]],
    [
      "a dependency of somebody else",
      [KIT, pkg("package.json", '-  "ws": "8.0.0"', '+  "ws": "9.0.0"')],
    ],
    [
      "a script",
      [KIT, pkg("package.json", '-  "version": "a"', '+  "version": "b"')],
    ],
    [
      "a line more",
      [pkg("package.json", '+  "version": "1.1.0",', '+  "main": "x.js"')],
    ],
  ])("is not %s", (_, files) => {
    expect(onlyReleases(files)).toBe(false)
  })
})

describe("a bot's release whose checks did not start", () => {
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
    fakes.forge.history = { own: null, merged: [["test"], ["test"]] }
    bench.reset()
    await test.db.organization.deleteMany()
    await test.pg.exec("DELETE FROM queue.jobs")
  })

  type Pull = NonNullable<Parameters<typeof bench.open>[2]>

  async function setUp({
    pull = {},
    files = RELEASE,
    data = {},
    org = {},
  }: {
    pull?: Pull
    files?: ForgeFileChange[]
    data?: Parameters<typeof bench.repo>[0]
    org?: object
  } = {}) {
    const repo = await bench.repo(data)
    await test.db.organization.updateMany({ data: { pullJudge: true, ...org } })
    bench.open(repo.fullName, 1, {
      author: "github-actions[bot]",
      isBot: true,
      headByPerson: false,
      checks: [],
      ...pull,
    })
    fakes.forge.patches.set(`${repo.fullName}#1`, files)
    await readPulls(test.db, bench.now())
    return repo
  }
  type Repo = Awaited<ReturnType<typeof setUp>>

  const row = async (repo: Repo) =>
    (await listOpenPulls(test.db, repo.orgId, {}, bench.now())).all[0]!
  const pushes = () => bench.calls("pushEmpty").length
  const merges = () => bench.calls("mergePullRequest").length
  async function seen() {
    for (let i = 0; i < 4; i++) {
      await bench.pass(3)
      await readPulls(test.db, bench.now())
    }
  }
  const checks = async (repo: Repo, state: "passed" | "failed") =>
    fakes.forge.checks.set((await bench.run(repo.id)).headSha, [ciCheck(state)])

  it.each([{}, { batching: true, slowChecks: ["e2e"] }])(
    "gets them started, and is judged only once they pass (%o)",
    async (data) => {
      const repo = await setUp({ data })
      expect(await row(repo)).toMatchObject({
        needsYou: false,
        ask: null,
        waitsFor: "Kaido starts its checks",
        state: { state: "fixing", reason: "in_line" },
      })
      await seen()
      expect(pushes()).toBe(1)
      expect(bench.sessions()).toEqual([])
      expect((await row(repo)).needsYou).toBe(false)
      expect(timelineOf(await bench.run(repo.id))).toContainEqual(
        expect.objectContaining({ event: PULL_RUN.startedHeld }),
      )
      await checks(repo, "passed")
      await seen()
      expect(bench.sessions()).toHaveLength(1)
      expect(merges()).toBe(0)
    },
  )

  it("merges by itself after that", async () => {
    const repo = await setUp()
    await seen()
    await checks(repo, "passed")
    await seen()
    const { sessionId } = await bench.run(repo.id)
    fakes.fixer.set(sessionId!, {
      state: "turn_ended",
      lastMessage: { text: "KAIDO-VERDICT: merge\nIt only releases." },
    })
    await seen()
    expect((await bench.run(repo.id)).state).toBe("merged")
    expect(merges()).toBe(1)
    expect(pushes()).toBe(1)
  })

  it("does not merge when they fail, or never start", async () => {
    const repo = await setUp()
    await seen()
    await checks(repo, "failed")
    await bench.pass(3)
    expect(await bench.run(repo.id)).toMatchObject({
      state: "stopped",
      outcome: PULL_RUN.stillRed,
    })
    const other = await setUp()
    await seen()
    await bench.pass(24 * 60)
    await seen()
    expect((await bench.run(other.id)).state).toBe("stopped")
    expect((await row(other)).needsYou).toBe(true)
    expect(merges()).toBe(0)
  })

  it("gets them started where Kaido may not merge, and asks then", async () => {
    const repo = await setUp({ org: { pullJudge: false } })
    await seen()
    expect(pushes()).toBe(1)
    await checks(repo, "passed")
    await seen()
    expect((await bench.run(repo.id)).state).toBe("passed")
    expect(bench.sessions()).toEqual([])
    expect(await row(repo)).toMatchObject({
      needsYou: true,
      checks: "passed",
    })
  })

  it.each<[string, Parameters<typeof setUp>[0]]>([
    ["a person's", { pull: { author: "sam", isBot: false } }],
    ["one of a fork", { pull: { ownBranch: false } }],
    ["one with code in it", { files: [KIT, { path: "a.ts", patch: "+a" }] }],
    ["one where the rule is off", { org: { pullCare: false } }],
    ["one where fixing is off", { data: { fixingEnabled: false } }],
  ])("is not %s", async (_, input) => {
    const repo = await setUp(input)
    await seen()
    expect(pushes()).toBe(0)
    expect((await row(repo)).needsYou).toBe(true)
  })

  it("is a person's where no checks run on others either", async () => {
    const repo = await setUp()
    fakes.forge.history = { own: null, merged: [[], []] }
    await seen()
    expect(pushes()).toBe(0)
    expect(bench.sessions()).toEqual([])
    expect(await row(repo)).toMatchObject({
      needsYou: true,
      judged: { verdict: "person", reason: "No checks ran on it." },
    })
    expect(await test.db.pullRun.count()).toBe(1)
  })
})
