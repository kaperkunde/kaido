import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { pullCard } from "@/lib/core/cards/pull"
import { resumePull } from "@/lib/core/issues/hold"
import { createTestDb, type TestDb } from "@/test/db"
import { resetOverrides, useFakes } from "@/test/fakes"
import { ciCheck, pullBench } from "@/test/pulls"

import { startPullCare } from "./care"
import { closePull } from "./close"
import { listOpenPulls } from "./list"
import { requestMerge } from "./merge"
import { tick as readPulls } from "./read"
import { bumpsOf, carriedBy } from "./update"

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
  fakes.forge.history = { own: ["test"], merged: [] }
  bench.reset()
  await test.db.organization.deleteMany()
  await test.pg.exec("DELETE FROM queue.jobs")
})

type Repo = Awaited<ReturnType<typeof bench.repo>>
type Pull = NonNullable<Parameters<typeof bench.open>[2]>

const TITLE = "Update dependency linter to v10"
const BOT = { author: "renovate[bot]", isBot: true, headByPerson: false }
const UNTIL = "The plugin for it has to support version 10 first."
const WHY = "This version drops the format that the app stores."

const change = (...lines: string[]) => [
  { path: "package.json", patch: ["@@ -1 +1 @@", ...lines].join("\n") },
]
const BUMP = change('-    "linter": "^9.0.0",', '+    "linter": "^10.0.0",')

function open(repo: Repo, number: number, pull: Pull = {}, diff = BUMP) {
  const made = bench.open(repo.fullName, number, {
    title: TITLE,
    ...BOT,
    ...pull,
  })
  fakes.forge.patches.set(`${repo.fullName}#${number}`, diff)
  return made
}

async function setUp(pull: Pull = {}, data = {}) {
  const repo = await bench.repo(data)
  const made = open(repo, 1, pull)
  await readPulls(test.db, bench.now())
  return { repo, open: made }
}

/** The list is read again, and the scheduler comes round. */
async function seen(minutes = 6) {
  await bench.pass(minutes)
  await readPulls(test.db, bench.now())
  await bench.pass()
  await bench.pass()
}
const list = (repo: Repo) => listOpenPulls(test.db, repo.orgId, {}, bench.now())
const row = async (repo: Repo, number = 1) =>
  (await list(repo)).all.find((pull) => pull.number === number)!
const card = async (repo: Repo) =>
  pullCard({
    pull: await row(repo),
    app: "App",
    issue: null,
    copy: { postToIssue: false } as never,
  })
const runs = () => test.db.pullRun.count()

async function says(repo: Repo, text: string) {
  const { sessionId } = await bench.run(repo.id)
  fakes.fixer.set(sessionId!, { state: "turn_ended", lastMessage: { text } })
  await bench.pass()
}

/** The bot pushes: another base, or another version. */
function pushes(
  repo: Repo,
  made: { head: string },
  checks = [ciCheck("failed")],
) {
  const sha = `sha:again-${Math.random()}`
  fakes.forge.heads.set(`${repo.fullName}:${made.head}`, sha)
  fakes.forge.checks.set(sha, checks)
}

const look = (repo: Repo) =>
  startPullCare(test.db, {
    orgId: repo.orgId,
    trigger: "schedule",
    now: bench.now(),
  })

describe("a dependency bot's update that fails", () => {
  it.each(["renovate[bot]", "dependabot[bot]"])(
    "of %s goes to the fixer at once, and nobody is asked",
    async (author) => {
      const { repo } = await setUp({ author })
      expect(await row(repo)).toMatchObject({
        needsYou: false,
        ask: null,
        waitsFor: "The fixer finds out why it fails, without you",
        state: { state: "fixing", reason: "in_line" },
      })
      await seen(1)
      expect(await bench.run(repo.id)).toMatchObject({
        trigger: "schedule",
        merge: false,
      })
      const { task } = bench.sessions()[0]!.run
      expect(task).toContain("KAIDO-HOLD:")
      expect(task).toContain("KAIDO-IGNORE:")
    },
  )

  it("comes to a person for the merge once it is green", async () => {
    const { repo } = await setUp()
    await seen(1)
    await bench.push(repo.id)
    await bench.pass()
    await bench.pass(3)
    expect((await bench.run(repo.id)).state).toBe("passed")
    expect(bench.calls("mergePullRequest")).toEqual([])
  })

  it("waits until all its checks are in", async () => {
    const { repo } = await setUp({
      checks: [ciCheck("failed"), ciCheck("pending", "e2e")],
    })
    await seen()
    expect(await runs()).toBe(0)
    expect((await row(repo)).needsYou).toBe(false)
    fakes.forge.checks.set("sha:topic-1", [
      ciCheck("failed"),
      ciCheck("passed", "e2e"),
      ciCheck("pending", "renovate/stability-days"),
    ])
    await seen()
    expect(await runs()).toBe(1)
  })

  it.each<[string, Pull, object]>([
    ["a person's", { author: "sam", isBot: false }, {}],
    ["another bot's", { author: "other[bot]" }, {}],
    ["one of a fork", { ownBranch: false }, {}],
    ["one where fixing is off", {}, { fixingEnabled: false }],
  ])("is not %s", async (_, pull, data) => {
    const { repo } = await setUp(pull, data)
    await seen()
    expect(await runs()).toBe(0)
    expect((await row(repo)).needsYou).toBe(true)
  })

  it("is asked about where the work on pull requests is off", async () => {
    const { repo } = await setUp()
    await test.db.organization.updateMany({ data: { pullCare: false } })
    await seen()
    expect(await runs()).toBe(0)
    expect((await row(repo)).needsYou).toBe(true)
  })

  it("counts towards the runs of a day", async () => {
    const { repo } = await setUp()
    open(repo, 2)
    await test.db.organization.updateMany({ data: { pullRunsPerDay: 1 } })
    await seen()
    await seen()
    expect(await runs()).toBe(1)
    const reasons = (await list(repo)).all.map(({ state }) => state.reason)
    expect(reasons).toContain("day_limit")
  })

  it("is not taken up again at the same commit", async () => {
    const { repo } = await setUp()
    await seen()
    await says(repo, "KAIDO-LEFT: It needs a rewrite.")
    await seen()
    expect(await runs()).toBe(1)
    expect((await row(repo)).needsYou).toBe(true)
  })

  it("gets new tries with another version, not with a rebase", async () => {
    const { repo, open: made } = await setUp()
    for (const count of [1, 2, 2]) {
      await seen()
      expect(await runs()).toBe(count)
      if ((await bench.run(repo.id)).state === "running") {
        await says(repo, "KAIDO-LEFT: It needs a rewrite.")
      }
      pushes(repo, made)
    }
    made.title = "Update dependency linter to v11"
    pushes(repo, made)
    await seen()
    expect(await runs()).toBe(3)
  })
})

describe("the same update in another pull request", () => {
  const MORE = change(
    '-    "linter": "^9.0.0"',
    '+    "linter": "^10.0.0"',
    '+    "helper": "^1.0.0"',
  )

  it("is waited for, also by the scheduled look", async () => {
    const repo = await bench.repo()
    open(repo, 1)
    open(
      repo,
      2,
      { author: "sam", isBot: false, checks: [ciCheck("passed")] },
      MORE,
    )
    await readPulls(test.db, bench.now())
    await seen()
    await look(repo)
    expect(await runs()).toBe(0)
    expect(await row(repo)).toMatchObject({
      needsYou: false,
      waitsFor: "Pull request 2 makes the same update. This one waits for it",
      state: { state: "waiting", reason: "pull_request" },
    })
    // It was closed without a merge.
    fakes.forge.openPulls.delete(`${repo.fullName}#2`)
    await seen()
    expect(await runs()).toBe(1)
  })

  const pull = (number: number, more = {}) => ({
    number,
    base: "main",
    author: "renovate",
    isBot: true,
    closed: false,
    bumps: ["package.json: a"],
    ...more,
  })
  const sam = { author: "sam", isBot: false }
  it.each([
    ["with more in it", { bumps: ["package.json: b", "package.json: a"] }, 2],
    ["of another version", { bumps: ["package.json: b"] }, null],
    ["into another branch", { base: "dev" }, null],
    ["that is closed", { closed: true }, null],
    ["not read yet", { bumps: null }, null],
    ["of a bot", { author: "renovate", isBot: true }, null],
  ])("is found: %s", (_, more, found) => {
    expect(carriedBy(pull(1), [pull(1), pull(2, { ...sam, ...more })])).toBe(
      found,
    )
  })

  it("is told by the versions, not by lock files or code", () => {
    const file = (path: string) => ({ path, patch: "@@ -1 +1 @@\n-a\n+b,\n c" })
    expect(
      bumpsOf(
        [
          "package.json",
          "pnpm-workspace.yaml",
          ".github/workflows/ci.yml",
          "docker/Dockerfile",
          "pnpm-lock.yaml",
          "src/a.ts",
        ].map(file),
      ),
    ).toEqual([
      "package.json: b",
      "pnpm-workspace.yaml: b",
      ".github/workflows/ci.yml: b",
      "docker/Dockerfile: b",
    ])
    expect(carriedBy(pull(1, { bumps: [] }), [pull(2, sam)])).toBeNull()
  })
})

describe("an update that should wait", () => {
  async function held() {
    const made = await setUp()
    await seen()
    await says(made.repo, `KAIDO-HOLD: ${UNTIL}`)
    return made
  }

  it("is put on hold with the reason, and left alone", async () => {
    const { repo, open: made } = await held()
    expect(await row(repo)).toMatchObject({
      needsYou: false,
      heldFor: UNTIL,
      waitsFor: UNTIL,
      state: { state: "on_hold" },
    })
    expect((await card(repo)).summary).toContain(UNTIL)
    pushes(repo, made)
    await seen()
    await look(repo)
    expect(await runs()).toBe(1)
    expect((await row(repo)).state.state).toBe("on_hold")
  })

  it("goes on with another version", async () => {
    const { repo, open: made } = await held()
    made.title = "Update dependency linter to v11"
    pushes(repo, made)
    await seen()
    expect(await test.db.pullHold.count()).toBe(0)
    expect(await runs()).toBe(2)
  })

  it("goes on once its checks pass", async () => {
    const { repo, open: made } = await held()
    pushes(repo, made, [ciCheck("passed")])
    await seen()
    expect((await row(repo)).state.state).not.toBe("on_hold")
  })

  it("comes to a person who ends the hold", async () => {
    const { repo } = await held()
    const by = { userId: null, name: "Kim" } as never
    const at = { orgId: repo.orgId, repoId: repo.id, number: 1 }
    await resumePull(test.db, { ...at, by, now: bench.now() })
    await seen()
    expect(await runs()).toBe(1)
    expect((await row(repo)).needsYou).toBe(true)
  })

  it("leaves a person's hold as it is", async () => {
    const { repo, open: made } = await setUp()
    await test.db.pullHold.create({
      data: { repoId: repo.id, prNumber: 1, byName: "Kim" },
    })
    made.title = "Update dependency linter to v11"
    pushes(repo, made, [ciCheck("passed")])
    await seen()
    expect(await test.db.pullHold.count()).toBe(1)
  })

  it("is not held against a person who asked for the merge", async () => {
    const { repo } = await setUp()
    await requestMerge(test.db, {
      orgId: repo.orgId,
      repoId: repo.id,
      number: 1,
      head: "sha:topic-1",
      base: "main",
      fix: true,
      acceptNoChecks: false,
      by: "Kim",
      mcp: false,
      now: bench.now(),
    })
    await bench.pass()
    expect(bench.sessions()[0]!.run.task).not.toContain("KAIDO-HOLD:")
    await says(repo, `KAIDO-HOLD: ${UNTIL}`)
    expect(await test.db.pullHold.count()).toBe(0)
    expect(await row(repo)).toMatchObject({ needsYou: true })
    expect((await card(repo)).summary).toContain(UNTIL)
  })

  it("is only a bot's", async () => {
    const { repo } = await setUp({ author: "sam", isBot: false })
    await look(repo)
    await bench.pass()
    expect(bench.sessions()[0]!.run.task).not.toContain("KAIDO-IGNORE:")
    await says(repo, `KAIDO-HOLD: ${UNTIL}`)
    expect(await test.db.pullHold.count()).toBe(0)
  })
})

describe("a version that should be ignored", () => {
  it("is asked about, also after a rebase, and then closed", async () => {
    const { repo, open: made } = await setUp()
    await seen()
    await says(repo, `KAIDO-IGNORE: ${WHY}`)
    expect(bench.calls("closePullRequest")).toEqual([])
    for (const rebased of [false, true]) {
      if (rebased) {
        pushes(repo, made)
        await seen()
        await look(repo)
      }
      expect(await runs()).toBe(1)
      const asked = await card(repo)
      expect(asked).toMatchObject({
        question: "Ignore this version of the update?",
        answers: [{ label: "Ignore version", act: { do: "close_pull" } }],
      })
      expect(asked.summary).toContain(WHY)
    }
    const closed = await closePull(test.db, {
      orgId: repo.orgId,
      repoId: repo.id,
      number: 1,
      head: (await row(repo)).head,
      by: "Kim",
      mcp: false,
      now: bench.now(),
    })
    expect(closed.ok).toBe(true)
    expect(bench.calls("closePullRequest")).toHaveLength(1)
  })

  it("is no question any more once it passes", async () => {
    const { repo, open: made } = await setUp()
    await seen()
    await says(repo, `KAIDO-IGNORE: ${WHY}`)
    pushes(repo, made, [ciCheck("passed")])
    await seen()
    expect((await card(repo)).question).not.toContain("Ignore")
  })
})
