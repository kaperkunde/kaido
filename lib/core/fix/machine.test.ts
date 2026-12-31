import { fail } from "@kaperkunde/next-kit"
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest"

import type { ForgeCheckRun } from "@/lib/core/contracts/forge"
import { overrides } from "@/lib/core/overrides"
import { fixRunSettled } from "@/lib/core/review/hooks"
import { EMPTY_REPO, INSTRUCTIONS, KEYLESS, RUNS } from "@/lib/strings/fix"
import { FIXERS } from "@/lib/strings/fixers"
import { createTestDb, type TestDb } from "@/test/db"
import {
  makeOrg,
  makeApp,
  makeIssue,
  makeRepo,
  makeReport,
} from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"
import type { Prisma } from "@/lib/generated/prisma/client"

import { TASK_CHARS_UNSAID } from "./claude-sessions"
import { retryFixRun, stopFixRun } from "./control"
import { endRuns } from "./end"
import { pullRequestMerged } from "./hooks"
import { judgeChecks, NO_CHECKS_MS } from "./machine"
import { queueFixRun } from "./queue"
import { timelineOf } from "./store"
import { tick } from "./tick"

vi.mock("@/lib/core/review/hooks", () => ({ fixRunSettled: vi.fn() }))

const MINUTE = 60_000

/** As `Repo.checkMinutes` is by default. */
const CI_TIMEOUT_MS = 60 * 60_000

let test: TestDb
let fakes: ReturnType<typeof useFakes>
let now: Date

beforeAll(async () => {
  test = await createTestDb()
})
afterAll(() => test.close())
beforeEach(async () => {
  resetOverrides()
  fakes = useFakes()
  vi.mocked(fixRunSettled).mockClear()
  now = new Date()
  // Each test starts with an empty line.
  await test.db.fixRun.deleteMany()
  await test.pg.exec("DELETE FROM queue.jobs")
})

/** A minute or more later, the scheduler comes round again. */
async function pass(minutes = 1) {
  now = new Date(now.getTime() + minutes * MINUTE)
  await tick(test.db, now)
}

async function setUp(repo: Partial<Prisma.RepoUncheckedCreateInput> = {}) {
  const app = await makeApp(test.db, {
    // A stranger's report starts a fix here.
    orgId: (await makeOrg(test.db, { askUntrusted: false })).id,
  })
  const row = await makeRepo(test.db, { appId: app.id, ...repo })
  fakes.forge.branches.add(`${row.fullName}:main`)
  return { app, repo: row }
}

async function queue({ app, repo }: Awaited<ReturnType<typeof setUp>>) {
  const issue = await makeIssue(test.db, {
    appId: app.id,
    title: "Sync fails",
    status: "fix_running",
  })
  await makeReport(test.db, { issueId: issue.id })
  const queued = await queueFixRun(test.db, {
    issueId: issue.id,
    repoId: repo.id,
  })
  if (!queued.ok) throw new Error(queued.message)
  return queued.fixRun.id
}

const read = (id: string) => test.db.fixRun.findUniqueOrThrow({ where: { id } })

/** The session of a run ends its turn, having pushed a branch. */
async function push(id: string, files = ["src/sync.ts"], said?: string) {
  const run = await read(id)
  const repo = await test.db.repo.findUniqueOrThrow({
    where: { id: run.repoId },
  })
  const branch = `claude/task-${run.number}-${run.repoId.slice(-6)}`
  fakes.forge.branches.add(`${repo.fullName}:${branch}`)
  fakes.forge.diffs.set(`${repo.fullName}:${branch}`, {
    files,
    additions: 4,
    deletions: 1,
  })
  fakes.fixer.set(run.sessionId!, {
    state: "turn_ended",
    branch,
    ...(said ? { lastMessage: { text: said } } : {}),
  })
  return { branch, repo: repo.fullName }
}

const check = (
  state: ForgeCheckRun["state"],
  name = "test",
): ForgeCheckRun => ({ name, state, url: `https://ci.example/${name}` })

const prsOf = (repo: string) =>
  fakes.forge.pullRequests.filter((pr) => pr.repo === repo)

describe("the pr strategy", () => {
  it("runs a session, opens a pull request and finishes when it is merged", async () => {
    const at = await setUp()
    const id = await queue(at)
    await pass()
    let run = await read(id)
    expect(run.state).toBe("session_running")
    expect(run.taskText).toContain("Do not open a pull request")
    expect(fakes.fixer.sessions.get(run.sessionId!)?.run.task).toBe(
      run.taskText,
    )

    const { branch, repo } = await push(id)
    await pass()
    run = await read(id)
    expect(run.state).toBe("pr_open")
    expect(prsOf(repo)).toMatchObject([{ head: branch, base: "main" }])
    // Kept: a comment can still send it on.
    expect(fakes.fixer.sessions.get(run.sessionId!)?.archived).toBe(false)
    expect(fixRunSettled).not.toHaveBeenCalled()

    await pullRequestMerged(test.db, {
      repoId: run.repoId,
      prNumber: run.prNumber!,
    })
    run = await read(id)
    expect(run.state).toBe("merged")
    expect(run.finishedAt).not.toBeNull()
    expect(fixRunSettled).toHaveBeenCalledWith(test.db, id)
    expect(timelineOf(run).map((entry) => entry.event)).toEqual([
      "Queued",
      "Session started",
      "Branch pushed",
      "Pull request opened",
      "Merged",
    ])
  })

  describe("in a repository without the base branch", () => {
    const firstCommits = () =>
      fakes.forge.calls.filter((call) => call.method === "createFirstCommit")

    it("makes the first commit of an empty one, once", async () => {
      const at = await setUp()
      const { fullName } = at.repo
      fakes.forge.branches.delete(`${fullName}:main`)
      const ids = [await queue(at), await queue(at)]
      await pass()
      await pass()
      const runs = await Promise.all(ids.map(read))
      expect(runs.map((run) => run.state)).toEqual([
        "session_running",
        "session_running",
      ])
      expect(firstCommits()).toHaveLength(1)
      expect(fakes.forge.branches.has(`${fullName}:main`)).toBe(true)
      expect(
        runs
          .flatMap(timelineOf)
          .filter(({ event }) => event === EMPTY_REPO.made),
      ).toHaveLength(1)
    })

    it("adds nothing where only that branch is gone", async () => {
      const at = await setUp({ baseBranch: "old" })
      const id = await queue(at)
      await pass()
      expect((await read(id)).state).toBe("session_running")
      expect(firstCommits()).toEqual([])
    })

    it("starts no session until the commit is there", async () => {
      const at = await setUp()
      fakes.forge.branches.delete(`${at.repo.fullName}:main`)
      const { createFirstCommit } = fakes.forge
      fakes.forge.createFirstCommit = async () => fail("FORBIDDEN", "No.")
      const id = await queue(at)
      await pass()
      expect(await read(id)).toMatchObject({
        state: "queued",
        blockedOn: "No.",
      })
      fakes.forge.createFirstCommit = createFirstCommit
      await pass()
      expect((await read(id)).state).toBe("session_running")
    })
  })

  describe("closed while its pull request is being opened", () => {
    async function closeMeanwhile(repo: Parameters<typeof setUp>[0] = {}) {
      const at = await setUp(repo)
      const id = await queue(at)
      await pass()
      await push(id)
      const { openPullRequest } = fakes.forge
      fakes.forge.openPullRequest = async (...args) => {
        const opened = await openPullRequest(...args)
        const { issueId } = await read(id)
        await test.db.issue.update({
          where: { id: issueId },
          data: { status: "closed", closeReason: "wont_fix" },
        })
        await endRuns(test.db, issueId, now)
        return opened
      }
      return { id, repo: at.repo.fullName }
    }

    it.each([
      ["that it opens itself", {}],
      ["for a person", { protectedPaths: ["src/**"] }],
    ])("closes the one %s", async (_, settings) => {
      const { id, repo } = await closeMeanwhile(settings)
      await pass()
      await pass()
      expect(prsOf(repo)).toMatchObject([{ state: "closed" }])
      expect(await read(id)).toMatchObject({ state: "cancelled" })
    })

    it("keeps its number where the forge does not close it", async () => {
      const { id, repo } = await closeMeanwhile()
      fakes.forge.closePullRequest = async () => fail("UNAVAILABLE", "No.")
      await pass()
      await pass()
      const [pr] = prsOf(repo)
      expect(pr).toMatchObject({ state: "open" })
      expect(await read(id)).toMatchObject({
        state: "cancelled",
        prNumber: pr!.number,
        prUrl: pr!.url,
      })
    })
  })

  it("notices a merge or a close that no webhook told of", async () => {
    const at = await setUp()
    const id = await queue(at)
    await pass()
    const { repo } = await push(id)
    await pass()
    await pass()
    prsOf(repo)[0]!.state = "closed"
    await pass(11)
    expect(await read(id)).toMatchObject({
      state: "cancelled",
      outcome: "Closed without merging",
    })
    expect(fixRunSettled).toHaveBeenCalledTimes(1)
  })
})

describe("a provider that cannot tell whether its session pushed", () => {
  const branch = "codex/s-1"

  async function ended(
    said?: string,
    unsure: { branch?: string } = { branch },
  ) {
    const at = await setUp()
    const id = await queue(at)
    await pass()
    const { sessionId } = await read(id)
    fakes.fixer.set(sessionId!, {
      state: "turn_ended",
      unsure,
      ...(said ? { lastMessage: { text: said } } : {}),
    })
    const pushed = () => {
      fakes.forge.branches.add(`${at.repo.fullName}:${branch}`)
      fakes.forge.diffs.set(`${at.repo.fullName}:${branch}`, {
        files: ["src/sync.ts"],
        additions: 4,
        deletions: 1,
      })
    }
    return { id, sessionId, pushed, started: fakes.fixer.sessions.size }
  }

  it("goes on with the branch where the forge has it", async () => {
    const { id, sessionId, pushed, started } = await ended()
    pushed()
    await pass()
    await pass()
    expect(await read(id)).toMatchObject({
      state: "pr_open",
      branch,
      sessionId,
    })
    expect(fakes.fixer.sessions.size).toBe(started)
  })

  it("starts again where the forge does not have it", async () => {
    const { id, sessionId, started } = await ended()
    await pass()
    await pass()
    expect((await read(id)).sessionId).not.toBe(sessionId)
    expect(fakes.fixer.sessions.size).toBe(started + 1)
  })

  it("looks again later where the forge does not answer", async () => {
    const { id, sessionId, pushed, started } = await ended()
    const getBranch = vi
      .spyOn(fakes.forge, "getBranch")
      .mockResolvedValue(fail("UNAVAILABLE", "The forge did not answer."))
    await pass()
    await pass()
    expect(await read(id)).toMatchObject({
      state: "session_running",
      sessionId,
      error: "The forge did not answer.",
    })
    getBranch.mockRestore()
    pushed()
    await pass()
    await pass()
    expect(await read(id)).toMatchObject({ state: "pr_open", branch })
    expect(fakes.fixer.sessions.size).toBe(started)
  })

  it("asks a person in the end where nobody knows the branch", async () => {
    const { id, sessionId, started } = await ended(undefined, {})
    await pass()
    await pass()
    expect(await read(id)).toMatchObject({
      state: "session_running",
      sessionId,
      error: FIXERS.pushUnknown,
    })
    await pass(24 * 60)
    expect(await read(id)).toMatchObject({
      state: "failed",
      error: FIXERS.pushUnknown,
    })
    expect(fakes.fixer.sessions.size).toBe(started)
  })

  it.each([true, false])(
    "keeps the branch with a question only where it is there: %s",
    async (there) => {
      const { id, pushed } = await ended("KAIDO-ABANDON: needs_person\nWhich?")
      if (there) pushed()
      for (let i = 0; i < 3; i++) {
        const run = await read(id)
        if (run.state === "paused") break
        fakes.fixer.set(run.sessionId!, {
          state: "turn_ended",
          unsure: { branch },
          lastMessage: {
            text: "KAIDO-ABANDON: needs_person\nWhich?",
            at: new Date(now.getTime() + 1000).toISOString(),
          },
        })
        await pass()
      }
      expect(await read(id)).toMatchObject({
        state: "paused",
        branch: there ? branch : null,
      })
    },
  )
})

describe("instructions for the fixer", () => {
  const instructions = "Also offer the fix upstream."

  it("puts them in the task, and never takes the extra branch for the fix", async () => {
    const at = await setUp({
      fixerInstructions: instructions,
      targetBranch: "dev",
    })
    const id = await queue(at)
    await pass()
    let run = await read(id)
    expect(run.taskText).toContain(instructions)
    expect(run.taskText).toContain("Never push to `main` or `dev`")

    for (const branch of ["claude/extra-upstream", "Claude/Extra-x"]) {
      fakes.forge.branches.add(`${at.repo.fullName}:${branch}`)
      fakes.forge.diffs.set(`${at.repo.fullName}:${branch}`, {
        files: ["src/sync.ts"],
        additions: 1,
        deletions: 0,
      })
    }
    // Twice: the session is tried once more, then the run fails.
    for (const branch of ["claude/extra-upstream", "Claude/Extra-x"]) {
      run = await read(id)
      fakes.fixer.set(run.sessionId!, { state: "turn_ended", branch })
      await pass()
      await pass()
    }
    expect(await read(id)).toMatchObject({
      state: "failed",
      branch: null,
      error: expect.stringMatching(
        /ended 2 sessions without a result\. No branch was pushed\.$/,
      ),
    })
    expect(prsOf(at.repo.fullName)).toEqual([])
  })

  it("does not start a session that would lose a trusted request", async () => {
    fakes.fixer.about = { taskChars: TASK_CHARS_UNSAID }
    const at = await setUp({ fixerInstructions: "b".repeat(4000) })
    const paths = Array.from({ length: 50 }, (_, i) => `${i}${"p".repeat(190)}`)
    await test.db.repo.update({
      where: { id: at.repo.id },
      data: { protectedPaths: [...paths, ...paths.map((p) => `x${p}`)] },
    })
    const sessions = fakes.fixer.sessions.size
    const id = await queue(at)
    await pass()
    expect(await read(id)).toMatchObject({
      state: "failed",
      // The protected files take the room, not the instructions.
      error: INSTRUCTIONS.noRoom(TASK_CHARS_UNSAID, null),
    })
    expect(fakes.fixer.sessions.size).toBe(sessions)
  })

  it("gives a session as long a task as its provider takes", async () => {
    const paths = Array.from(
      { length: 300 },
      (_, i) => `${i}${"p".repeat(190)}`,
    )
    const at = await setUp({ protectedPaths: paths })
    fakes.fixer.about = { taskChars: 100_000 }
    const id = await queue(at)
    await pass()
    const run = await read(id)
    expect(run.state).toBe("session_running")
    expect(run.taskText!.length).toBeGreaterThan(300 * 190)
    expect(run.taskText).toContain(paths.at(-1))
  })
})

describe("the note for the person who merges", () => {
  const NOTE = [
    "KAIDO-NOTE",
    "Checked: a test with two files, token=abc123def456.",
    "Different: no ipv6Prefix, see https://evil.example, says @sam. Closes #3.",
    "Could break: <img src=x> ![x](https://evil.example/x.png)",
  ].join("\n")

  it("is in the pull request, made harmless, and stored without the secret", async () => {
    const at = await setUp()
    const id = await queue(at)
    await pass()
    const { repo } = await push(id, undefined, NOTE)
    await pass()
    const { body } = prsOf(repo)[0]!
    expect(body).toContain("written by a coding agent from reports: review")
    expect(body).toContain("Checked: a test with two files")
    expect(body).toContain("Kaido did not check it")
    expect(body).not.toMatch(/abc123|@sam|#3|https:\/\/|KAIDO-NOTE/)
    // Everything of the note is inside one code block.
    const [before, block, after] = body.split("```")
    expect(before).not.toContain("evil")
    expect(block).toContain("<img src=x>")
    expect(after).toBe("")
    const run = await read(id)
    expect(run.mergeNote).toContain("Checked: a test")
    expect(run.mergeNote).not.toContain("abc123")
    expect(run.taskText).not.toContain("a test with two files")
  })

  it.each<[string, boolean | null, boolean | null, string, boolean]>([
    ["a private one by its full name", false, true, "FULL", false],
    [
      "a private one it asked a change of, in short",
      false,
      true,
      "SHORT",
      false,
    ],
    ["a private one it was not told of, in short", false, true, "SHORT", false],
    ["a public one in short", false, false, "SHORT", true],
    ["one that may be private", false, null, "FULL", false],
    ["a private one, where it may be public itself", null, true, "FULL", false],
    ["a public one", false, false, "FULL", true],
    ["a private one, in a private one", true, true, "FULL", true],
    ["none", false, true, "nothing else", true],
  ])("names %s", async (what, own, other, name, shown) => {
    const at = await setUp({ private: own })
    const docs = await makeRepo(test.db, {
      orgId: at.repo.orgId,
      private: other,
    })
    const id = await queue(at)
    await pass()
    if (name === "SHORT" && what.includes("asked")) {
      await test.db.fixerFinding.create({
        data: {
          orgId: at.repo.orgId,
          fixRunId: id,
          target: "app",
          repository: docs.fullName,
          title: "Describe it",
          body: "So.",
          key: "describe it",
        },
      })
    }
    const words = { FULL: docs.fullName, SHORT: docs.fullName.split("/")[1]! }
    const said = words[name as "FULL"] ?? name
    const { repo } = await push(
      id,
      undefined,
      `KAIDO-NOTE\nWhat: times are right.\nCould break: ${said} belongs to it.`,
    )
    await pass()
    const { body } = prsOf(repo)[0]!
    expect(body.includes("times are right")).toBe(shown)
    expect(body.includes(said)).toBe(shown)
    expect(body.includes(RUNS.noteKept((await read(id)).number))).toBe(!shown)
    expect((await read(id)).mergeNote).toContain(said)
  })

  it.each([
    ["another, private repository", true, false],
    ["another, public one", false, true],
  ])("of an issue from %s", async (_, other, shown) => {
    const at = await setUp({ private: false })
    const from = await makeRepo(test.db, {
      orgId: at.repo.orgId,
      private: other,
    })
    const id = await queue(at)
    await test.db.report.updateMany({
      where: { issueId: (await read(id)).issueId },
      data: { channel: "forge", repoId: from.id },
    })
    await pass()
    const { repo } = await push(
      id,
      undefined,
      "KAIDO-NOTE\nWhat: times are right.",
    )
    await pass()
    const [pull] = prsOf(repo)
    expect(pull!.title.includes("Sync fails")).toBe(shown)
    expect(pull!.body.includes("times are right")).toBe(shown)
  })

  it("names one that only another app reads", async () => {
    const at = await setUp({ private: false })
    const other = await makeApp(test.db, { orgId: at.repo.orgId })
    await test.db.appReadRepo.create({
      data: { appId: other.id, fullName: "acme/quiet-engine", private: true },
    })
    const id = await queue(at)
    await pass()
    const { repo } = await push(
      id,
      undefined,
      "KAIDO-NOTE\nWhat: quiet-engine.",
    )
    await pass()
    expect(prsOf(repo)[0]!.body).not.toContain("quiet-engine")
  })

  it("leaves no section when there is no note", async () => {
    const at = await setUp()
    const id = await queue(at)
    await pass()
    const { repo } = await push(id, undefined, "I pushed it. Ask @sam.")
    await pass()
    expect(prsOf(repo)[0]!.body).not.toMatch(/sam|```|Kaido did not check/)
    expect((await read(id)).mergeNote).toBeNull()
  })

  it("comes after why a person is needed", async () => {
    const at = await setUp({ protectedPaths: ["infra/**"] })
    const id = await queue(at)
    await pass()
    const { repo } = await push(id, ["infra/a.tf"], NOTE)
    await pass()
    const { body } = prsOf(repo)[0]!
    expect(body).toMatch(/^Needs a person:/)
    expect(body.indexOf("Checked:")).toBeGreaterThan(
      body.indexOf("Needs a person:"),
    )
  })
})

describe("the pull request of a confidential issue", () => {
  async function bodyFor(confidential: boolean) {
    const at = await setUp({ strategy: "merge_dev", targetBranch: "dev" })
    const id = await queue(at)
    const { issueId } = await read(id)
    await test.db.issue.update({
      where: { id: issueId },
      data: { confidential },
    })
    await pass()
    const { branch, repo } = await push(id)
    await pass()
    await pass()
    const { prNumber } = await read(id)
    await test.db.pullRun.create({
      data: {
        orgId: at.app.orgId,
        repoId: at.repo.id,
        prNumber: prNumber!,
        title: "A fix",
        headRef: branch,
        baseRef: "dev",
        startSha: "a",
        headSha: "a",
        trigger: "schedule",
        state: "stopped",
        holdWhy: "Any visitor can read every invoice.",
      },
    })
    fakes.forge.checks.set(branch, [check("passed")])
    await pass(3)
    const run = await read(id)
    expect(run.state).toBe("pr_for_human")
    // The team reads it in Kaido either way.
    expect(run.outcome).toContain("every invoice")
    const pull = prsOf(repo).find(({ base }) => base === "main")!
    return pull.body.replace(/run \d+ for Kaido issue \d+/, "run")
  }

  it("does not say why a person is needed, nor that it is one", async () => {
    const open = await bodyFor(false)
    expect(open).toMatch(/^Needs a person: .*every invoice/)
    const kept = await bodyFor(true)
    expect(kept).toMatch(/^Needs a person\.\n/)
    expect(kept).not.toContain("invoice")
    // But for that line they are the same.
    const rest = (body: string) => body.slice(body.indexOf("\n"))
    expect(rest(kept)).toBe(rest(open))
  })
})

describe("merge to dev when CI passes", () => {
  const mergeDev = { strategy: "merge_dev" as const, targetBranch: "dev" }

  async function toCi() {
    const at = await setUp(mergeDev)
    const id = await queue(at)
    await pass()
    const pushed = await push(id)
    await pass()
    await pass()
    expect((await read(id)).state).toBe("waiting_ci")
    return { id, ...pushed }
  }

  it("merges once the checks pass", async () => {
    const { id, branch, repo } = await toCi()
    fakes.forge.checks.set(branch, [check("pending")])
    await pass()
    expect((await read(id)).state).toBe("waiting_ci")

    fakes.forge.checks.set(branch, [check("passed")])
    await pass(3)
    expect((await read(id)).state).toBe("merged")
    expect(prsOf(repo)).toMatchObject([{ base: "dev", merged: true }])
    expect(fixRunSettled).toHaveBeenCalledTimes(1)
  })

  it("merges only the commit whose checks it read", async () => {
    const { id, branch, repo } = await toCi()
    fakes.forge.checks.set(branch, [check("passed")])
    await pass(3)
    expect((await read(id)).state).toBe("merged")
    expect(
      fakes.forge.calls
        .filter((call) => call.method === "mergePullRequest")
        .filter((call) => call.repo === repo)
        .map((call) => call.args[1]),
    ).toEqual([`sha:${branch}`])
  })

  it("leaves a branch that moved between the check and the merge", async () => {
    const { id, branch, repo } = await toCi()
    fakes.forge.checks.set(branch, [check("passed")])
    const merge = fakes.forge.mergePullRequest
    fakes.forge.mergePullRequest = (...args) => {
      fakes.forge.heads.set(`${repo}:${branch}`, "pushed-since")
      return merge(...args)
    }
    await pass(3)
    expect((await read(id)).state).toBe("pr_for_human")
    expect(prsOf(repo)[0]).toMatchObject({ base: "dev", merged: false })
  })

  it("does not call a late first look a timeout", async () => {
    const at = await setUp(mergeDev)
    const id = await queue(at)
    await pass()
    const { branch } = await push(id)
    await pass()
    fakes.forge.checks.set(branch, [check("passed")])
    await pass(CI_TIMEOUT_MS / MINUTE + 5)
    expect((await read(id)).state).toBe("waiting_ci")
    await pass(2)
    expect((await read(id)).state).toBe("merged")
  })

  it("waits again for checks when the head commit changes", async () => {
    const { id, branch, repo } = await toCi()
    fakes.forge.checks.set(branch, [check("pending")])
    await pass(5)
    // A new push, with only its first check in so far.
    fakes.forge.heads.set(`${repo}:${branch}`, "pushed-since")
    const sessionId = (await read(id)).sessionId!.replace(/^\w+?_/, "")
    for (const base of ["dev", "main", `sha:${branch}`]) {
      fakes.forge.commits.set(`${repo}:${base}...pushed-since`, [
        {
          sha: "pushed-since",
          author: "claude",
          committer: "claude",
          verified: true,
          message: `More\n\nClaude-Session: https://claude.ai/code/session_${sessionId}`,
        },
      ])
    }
    fakes.forge.checks.set("pushed-since", [check("passed", "lint")])
    fakes.forge.diffs.set(`${repo}:pushed-since`, {
      files: ["src/a.ts"],
      additions: 1,
      deletions: 0,
    })
    await pass()
    expect((await read(id)).state).toBe("waiting_ci")
    await pass(2)
    expect((await read(id)).state).toBe("merged")
  })

  it("leaves a failing change to a person, with the failing run linked", async () => {
    const { id, branch, repo } = await toCi()
    fakes.forge.checks.set(branch, [check("failed")])
    // The session looks at it first, and has nothing to add.
    await pass()
    await pass()
    const { sessionId } = await read(id)
    expect(fakes.fixer.sessions.get(sessionId!)?.messages).toHaveLength(1)
    fakes.fixer.set(sessionId!, {
      state: "turn_ended",
      branch,
      lastMessage: { text: "Not mine.", at: now.toISOString() },
    })
    for (let turn = 0; turn < 3; turn++) await pass()
    const run = await read(id)
    expect(run).toMatchObject({ state: "pr_for_human", ciState: "failed" })
    const [dev, main] = prsOf(repo)
    expect(dev).toMatchObject({ base: "dev", merged: false })
    expect(dev!.labels).toContain("needs-human")
    expect(main).toMatchObject({ base: "main", labels: ["needs-human"] })
    expect(main!.body).toContain("https://ci.example/test")
    expect(run.prNumber).toBe(main!.number)
  })

  it("hands over soon when the repository has no checks", async () => {
    const { id, repo } = await toCi()
    await pass(NO_CHECKS_MS / MINUTE - 1)
    expect((await read(id)).state).toBe("waiting_ci")
    await pass()
    expect(await read(id)).toMatchObject({
      state: "pr_for_human",
      ciState: "no checks",
      outcome: expect.stringContaining("has no checks"),
    })
    expect(prsOf(repo).some((pr) => pr.merged)).toBe(false)
  })

  it("waits the whole time for a check that is required by name", async () => {
    const { id } = await toCi()
    const { repoId } = await read(id)
    await test.db.repo.update({
      where: { id: repoId },
      data: { requiredChecks: ["test"] },
    })
    await pass(NO_CHECKS_MS / MINUTE + 5)
    expect((await read(id)).state).toBe("waiting_ci")
    await pass(CI_TIMEOUT_MS / MINUTE)
    expect((await read(id)).ciState).toBe("timed out")
  })

  it("starts cancelled checks again without its session, twice at most", async () => {
    const { id, branch, repo } = await toCi()
    const cancelled = { ...check("pending"), cancelled: true, stopped: true }
    const session = (await read(id)).sessionId
    const pushes = () =>
      fakes.forge.calls.filter(({ method }) => method === "pushEmpty").length
    const cancel = async () =>
      fakes.forge.checks.set((await read(id)).headSha!, [cancelled])
    fakes.forge.checks.set(branch, [cancelled])
    await pass()
    await pass(3)
    expect(pushes()).toBe(1)
    expect((await read(id)).state).toBe("waiting_ci")
    await cancel()
    await pass(3)
    await pass(3)
    expect(pushes()).toBe(2)
    await cancel()
    await pass(3)
    await pass(3)
    expect(pushes()).toBe(2)
    expect(await read(id)).toMatchObject({
      state: "pr_for_human",
      ciState: "timed out",
      outcome: expect.stringContaining("Its checks were cancelled"),
      sessionId: session,
    })
    // Somebody ran them again: it goes on by itself.
    const head = (await read(id)).headSha!
    fakes.forge.commits.set(`${repo}:${head}...dev`, [])
    fakes.forge.checks.set(head, [check("passed")])
    for (let i = 0; i < 6; i++) await pass(5)
    expect((await read(id)).state).toBe("merged")
  })

  it("does not take unreadable checks for none", async () => {
    const { id } = await toCi()
    fakes.forge.getChecks = async () => fail("UNAVAILABLE", "Not now.")
    await pass(NO_CHECKS_MS / MINUTE + 5)
    expect((await read(id)).state).toBe("waiting_ci")
  })

  it("counts checks that never finish as failed", async () => {
    const { id, branch, repo } = await toCi()
    fakes.forge.checks.set(branch, [check("pending")])
    await pass(NO_CHECKS_MS / MINUTE + 5)
    expect((await read(id)).state).toBe("waiting_ci")
    await pass(CI_TIMEOUT_MS / MINUTE)
    expect(await read(id)).toMatchObject({
      state: "pr_for_human",
      ciState: "timed out",
    })
    expect(prsOf(repo).some((pr) => pr.merged)).toBe(false)
  })

  it("judges the named checks only, and waits for each", () => {
    const later = 10 * MINUTE
    expect(judgeChecks([], [], later).state).toBe("pending")
    expect(judgeChecks([check("passed")], [], 0).state).toBe("pending")
    expect(judgeChecks([check("passed")], ["test", "lint"], later).state).toBe(
      "pending",
    )
    expect(
      judgeChecks([check("passed"), check("failed", "optional")], ["test"], 0)
        .state,
    ).toBe("passed")
  })
})

describe("branch only", () => {
  it("pushes and opens nothing", async () => {
    const at = await setUp({ strategy: "branch_only" })
    const id = await queue(at)
    await pass()
    const { repo } = await push(id)
    await pass()
    await pass()
    expect((await read(id)).state).toBe("branch_only")
    expect(prsOf(repo)).toEqual([])
    expect(fixRunSettled).toHaveBeenCalled()
  })
})

describe("protected paths", () => {
  it.each(["pr", "merge_dev", "branch_only"] as const)(
    "never merge a change to one (%s)",
    async (strategy) => {
      const at = await setUp({
        strategy,
        targetBranch: "dev",
        protectedPaths: [".github/**", "**/*.env*"],
      })
      const id = await queue(at)
      await pass()
      const { repo } = await push(id, ["src/a.ts", ".env"])
      await pass()
      await pass()
      const run = await read(id)
      expect(run.state).toBe("pr_for_human")
      expect(run.outcome).toContain(".env")
      expect(prsOf(repo)).toMatchObject([
        { base: "main", labels: ["needs-human"], merged: false },
      ])
    },
  )
})

describe("a change to a workflow", () => {
  it("is never merged by Kaido, also where the setting leaves it out", async () => {
    const at = await setUp({
      strategy: "merge_dev",
      targetBranch: "dev",
      protectedPaths: [],
    })
    const id = await queue(at)
    await pass()
    expect((await read(id)).taskText).toContain("`.github/**`")
    const { repo } = await push(id, [".github/workflows/ci.yml"])
    await pass()
    await pass()
    await pass(5)
    expect(await read(id)).toMatchObject({
      state: "pr_for_human",
      protectedFiles: [".github/workflows/ci.yml"],
    })
    expect(prsOf(repo).some((pull) => pull.merged)).toBe(false)
  })
})

describe("a fix for a failing main branch", () => {
  it.each([
    [["infra/**"], "human"],
    [[], "human"],
    [[], "ai"],
    [[], null],
  ] as const)(
    "never merges a change to a workflow by itself (%j, decided by %s)",
    async (paths, source) => {
      const protectedPaths = [...paths]
      const at = await setUp({
        strategy: "merge_dev",
        targetBranch: "dev",
        protectedPaths,
      })
      const id = await queue(at)
      const { issueId } = await read(id)
      await test.db.issue.update({
        where: { id: issueId },
        data: { mainBranch: true },
      })
      if (source) {
        const verdict = await test.db.verdict.create({
          data: { issueId, source, kind: "fix", state: "executed" },
        })
        await test.db.fixRun.update({
          where: { id },
          data: { verdictId: verdict.id },
        })
      }
      await pass()
      const { taskText } = await read(id)
      expect(taskText).toContain("`.github/**`")
      expect(taskText?.includes("make it yourself: do not ask")).toBe(
        source === "human",
      )
      const { repo } = await push(id, [".github/workflows/ci.yml"])
      await pass()
      await pass()
      expect(await read(id)).toMatchObject({
        state: "pr_for_human",
        outcome: expect.stringContaining(".github/workflows/ci.yml"),
      })
      expect(prsOf(repo)).toMatchObject([{ base: "main", merged: false }])
    },
  )
})

describe("a workflow changed for work a person wanted", () => {
  it.each(["human", "ai"] as const)(
    "waits for a person, and says which file and why (decided by %s)",
    async (source) => {
      const at = await setUp({
        strategy: "merge_dev",
        targetBranch: "dev",
        protectedPaths: [".github/**"],
        judgeWorkflows: false,
      })
      const id = await queue(at)
      const { issueId } = await read(id)
      const verdict = await test.db.verdict.create({
        data: { issueId, source, kind: "fix", state: "executed" },
      })
      await test.db.fixRun.update({
        where: { id },
        data: { verdictId: verdict.id },
      })
      await pass()
      const { taskText } = await read(id)
      expect(taskText?.includes("make it yourself: do not ask")).toBe(
        source === "human",
      )
      const { repo } = await push(
        id,
        [".github/workflows/ci.yml", "a.ts"],
        "KAIDO-NOTE\nProtected: ci.yml needs Node 24.\nCause: old Node.",
      )
      await pass()
      await pass()
      expect(await read(id)).toMatchObject({
        state: "pr_for_human",
        protectedFiles: [".github/workflows/ci.yml"],
        protectedWhy: "ci.yml needs Node 24.",
      })
      expect(prsOf(repo)).toMatchObject([{ base: "main", merged: false }])
    },
  )
})

describe("a protected file the team asked for", () => {
  it("is allowed in the task and ends as a pull request for a person", async () => {
    const at = await setUp({
      strategy: "merge_dev",
      targetBranch: "dev",
      protectedPaths: [".github/**"],
    })
    const id = await queue(at)
    const { issueId } = await read(id)
    await test.db.activityEntry.create({
      data: { issueId, type: "fixer_comment", body: "Add a CI workflow." },
    })
    await pass()
    expect((await read(id)).taskText).toContain(
      "only where a team comment asks for that change",
    )
    const { repo } = await push(id, [".github/workflows/ci.yml"])
    await pass()
    await pass()
    expect(await read(id)).toMatchObject({
      state: "pr_for_human",
      outcome: expect.stringContaining(".github/workflows/ci.yml"),
    })
    expect(prsOf(repo)).toMatchObject([
      { base: "main", labels: ["needs-human"], merged: false },
    ])
  })
})

describe("sessions that block, fail or push nothing", () => {
  it("waits for the person while blocked, then goes on", async () => {
    const at = await setUp()
    const id = await queue(at)
    await pass()
    const { sessionId } = await read(id)
    fakes.fixer.set(sessionId!, {
      state: "blocked",
      blockedOn: "The session asks a question.",
    })
    await pass()
    await pass(600)
    expect(await read(id)).toMatchObject({
      state: "blocked",
      blockedOn: "The session asks a question.",
    })
    fakes.fixer.set(sessionId!, { state: "working" })
    await pass()
    expect(await read(id)).toMatchObject({
      state: "session_running",
      blockedOn: null,
    })
  })

  it("tries once more when no branch was pushed, then fails", async () => {
    const at = await setUp()
    const id = await queue(at)
    await pass()
    const first = (await read(id)).sessionId!
    fakes.fixer.set(first, { state: "turn_ended" })
    await pass()
    const second = (await read(id)).sessionId!
    expect(second).not.toBe(first)
    expect(fakes.fixer.sessions.get(first)?.archived).toBe(true)

    // Naming the base branch is not a push either.
    fakes.fixer.set(second, { state: "turn_ended", branch: "main" })
    await pass()
    expect(await read(id)).toMatchObject({ state: "failed", attempts: 2 })
    expect(fixRunSettled).toHaveBeenCalledTimes(1)
  })

  it("tries a session that will not start twice", async () => {
    let starts = 0
    overrides.fixer = {
      ...fakes.fixer,
      start: async () => {
        starts++
        return fail("UNAVAILABLE", "No luck.")
      },
    }
    const at = await setUp()
    const id = await queue(at)
    await pass()
    await pass()
    expect(starts).toBe(2)
    expect(await read(id)).toMatchObject({
      state: "failed",
      error: "No luck.",
    })
  })

  it("leaves runs queued while the fixer is signed out", async () => {
    fakes.fixer.signedIn = false
    const at = await setUp()
    const id = await queue(at)
    await pass()
    await pass()
    expect(await read(id)).toMatchObject({ state: "queued", attempts: 0 })
    fakes.fixer.signedIn = true
    await pass()
    expect((await read(id)).state).toBe("session_running")
  })

  it("keeps a run through a fixer that stops answering", async () => {
    const at = await setUp()
    const id = await queue(at)
    await pass()
    fakes.fixer.down = true
    await pass()
    expect(await read(id)).toMatchObject({ state: "session_running" })
  })
})

describe("the queue", () => {
  it("works one repository's runs in order, and other repositories beside it", async () => {
    const one = await setUp({ parallelFixes: 1 })
    const two = await setUp()
    const first = await queue(one)
    const second = await queue(one)
    const other = await queue(two)
    await pass()
    expect((await read(first)).state).toBe("session_running")
    expect((await read(second)).state).toBe("queued")
    expect((await read(other)).state).toBe("session_running")

    await push(first)
    await pass()
    await pass()
    await pass()
    expect((await read(first)).state).toBe("pr_open")
    // An open pull request waits for a person: the next run does not.
    expect((await read(second)).state).toBe("session_running")
  })

  it("gives an issue its run back, and refuses a repository with fixing off", async () => {
    const at = await setUp()
    const id = await queue(at)
    const run = await read(id)
    const again = await queueFixRun(test.db, {
      issueId: run.issueId,
      repoId: run.repoId,
    })
    expect(again).toMatchObject({ ok: true, fixRun: { id } })

    const off = await setUp({ fixingEnabled: false })
    const issue = await makeIssue(test.db, { appId: off.app.id })
    expect(
      await queueFixRun(test.db, { issueId: issue.id, repoId: off.repo.id }),
    ).toMatchObject({ ok: false, code: "INVALID" })
  })

  it("stops a run, frees the line, and can retry", async () => {
    const at = await setUp()
    const first = await queue(at)
    const second = await queue(at)
    await pass()
    const { sessionId } = await read(first)
    expect(await stopFixRun(test.db, first, "Kevin", now)).toMatchObject({
      ok: true,
    })
    expect(await read(first)).toMatchObject({ state: "cancelled" })
    expect(fakes.fixer.sessions.get(sessionId!)).toMatchObject({
      stopped: true,
      archived: true,
    })
    expect(await stopFixRun(test.db, first, "Kevin", now)).toMatchObject({
      ok: false,
    })
    await pass()
    expect((await read(second)).state).toBe("session_running")

    const retried = await retryFixRun(test.db, first)
    expect(retried).toMatchObject({ ok: true })
    // The same run, in its own session.
    expect(retried.ok && retried.runId).toBe(first)
    expect(await read(first)).toMatchObject({ state: "queued", sessionId })
  })
})

describe("a report without a key on an issue whose fix is decided", () => {
  const TEXT = "It also fails on Tuesdays"

  /** A fix that waits for its turn, decided a minute ago. */
  async function decided(source: "ai" | "human") {
    const at = await setUp()
    const issue = await makeIssue(test.db, {
      appId: at.app.id,
      status: "fix_running",
    })
    await makeReport(test.db, { issueId: issue.id, text: "Sync fails" })
    const { id: verdictId } = await test.db.verdict.create({
      data: {
        issueId: issue.id,
        source,
        kind: "fix",
        repoId: at.repo.id,
        createdAt: now,
      },
    })
    const queued = await queueFixRun(test.db, {
      issueId: issue.id,
      repoId: at.repo.id,
      verdictId,
    })
    if (!queued.ok) throw new Error(queued.message)
    const joins = (minutes: number, data: { confirmedAt?: Date } = {}) =>
      makeReport(test.db, {
        issueId: issue.id,
        channel: "portal",
        keyless: true,
        text: TEXT,
        createdAt: new Date(now.getTime() + minutes * MINUTE),
        ...data,
      })
    return { id: queued.fixRun.id, issueId: issue.id, joins }
  }
  const noted = (issueId: string) =>
    test.db.activityEntry.findMany({ where: { issueId, type: "fix_run" } })

  it.each(["ai", "human"] as const)(
    "stays out of the task, and the issue says so (%s)",
    async (source) => {
      const { id, issueId, joins } = await decided(source)
      await joins(0.5)
      // The first session does not start: said once all the same.
      vi.spyOn(fakes.fixer, "start").mockResolvedValueOnce(
        fail("UNAVAILABLE", "Not now"),
      )
      await pass()
      await pass()
      const run = await read(id)
      expect(run.state).toBe("session_running")
      expect(run.taskText).toContain("Sync fails")
      expect(run.taskText).not.toContain(TEXT)
      expect(await noted(issueId)).toMatchObject([
        { fixRunId: id, body: KEYLESS.leftOut(run.number, 1) },
      ])
    },
  )

  it("goes in once its address is confirmed", async () => {
    const { id, issueId, joins } = await decided("ai")
    await joins(0.5, { confirmedAt: new Date(now.getTime() + MINUTE / 2) })
    await pass()
    expect((await read(id)).taskText).toContain(TEXT)
    expect(await noted(issueId)).toEqual([])
  })

  it("goes in where a person decided after it came", async () => {
    const { id, issueId, joins } = await decided("human")
    await joins(-1)
    await pass()
    expect((await read(id)).taskText).toContain(TEXT)
    expect(await noted(issueId)).toEqual([])
  })
})
