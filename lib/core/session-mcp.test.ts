import { USE_THIS_WHEN, catalogueProblems } from "@kaperkunde/mcp/testing"
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest"

import { requestMerge } from "@/lib/core/pulls/merge"
import { FIX_END_TOOLS } from "@/lib/core/fix/task"
import { DOCS_TOOL, topicsHere, topicText } from "@/lib/core/fix/topics"
import { PULL_END_TOOLS } from "@/lib/core/pulls/task"
import { resetEnv } from "@/lib/env"
import type { Repo } from "@/lib/generated/prisma/client"
import { HANDOVER } from "@/lib/strings/findings"
import { ASK, askLine } from "@/test/ask"
import { createTestDb, type TestDb } from "@/test/db"
import { makeApp, makeIssue, makeRepo } from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"
import { pullBench } from "@/test/pulls"
import { askKeyCall, keyFor } from "@/test/run-key"

import { ASK_CALLS_MAX } from "./fix/ask-call"
import { queueFixRun } from "./fix/queue"
import { tick } from "./fix/tick"
import { handleSessionMcp, SESSION_TOOLS } from "./session-mcp"

/** A session that says by a tool how it ends. */

let test: TestDb
let fakes: ReturnType<typeof useFakes>
let now: Date
const url = process.env.KAIDO_URL
const BRANCH = "claude/export"

beforeAll(async () => {
  test = await createTestDb()
})
afterAll(() => test.close())
beforeEach(async () => {
  resetOverrides()
  fakes = useFakes()
  now = new Date()
  process.env.KAIDO_URL = "https://kaido.example"
  resetEnv()
  await test.db.fixRun.deleteMany()
  await test.db.pullRun.deleteMany()
  await test.db.fixerConnection.deleteMany()
  await test.pg.exec("DELETE FROM queue.jobs")
})
afterEach(() => {
  process.env.KAIDO_URL = url
  resetEnv()
})

async function pass(minutes = 1) {
  now = new Date(now.getTime() + minutes * 60_000)
  await tick(test.db, now)
}
const read = (id: string) => test.db.fixRun.findUniqueOrThrow({ where: { id } })
const keyIn = (task: string) => keyFor(test.db, task)

/** What a repository commits so that its sessions get the tools. */
const setUp = (fullName: string, address = "https://kaido.example") =>
  fakes.forge.texts.set(`${fullName}:.mcp.json`, {
    before: null,
    after: JSON.stringify({
      mcpServers: { any: { type: "http", url: `${address}/mcp/session` } },
    }),
  })

async function running(
  prepare: (repo: Repo) => unknown = (repo) => setUp(repo.fullName),
) {
  const app = await makeApp(test.db)
  const repo = await makeRepo(test.db, { appId: app.id })
  await prepare(repo)
  const issue = await makeIssue(test.db, {
    appId: app.id,
    status: "fix_running",
  })
  const queued = await queueFixRun(test.db, {
    issueId: issue.id,
    repoId: repo.id,
  })
  if (!queued.ok) throw new Error(queued.message)
  await pass()
  const { id } = queued.fixRun
  const { task } = fakes.fixer.sessions.get((await read(id)).sessionId!)!.run
  return { id, issue, repo, task, key: (await keyIn(task))! }
}

async function rpc(method: string, params: Record<string, unknown> = {}) {
  const response = await handleSessionMcp(
    test.db,
    new Request("https://kaido.example/mcp/session", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
  )
  return ((await response.json()) as { result: Record<string, unknown> }).result
}

async function call(name: string, args: Record<string, unknown>) {
  const result = (await rpc("tools/call", { name, arguments: args })) as {
    isError?: boolean
    content: { text: string }[]
  }
  return { failed: result.isError === true, text: result.content[0]!.text }
}

/** The session's turn ends, with words that mean nothing to Kaido. */
async function say(id: string, text = "Done.", branch?: string) {
  fakes.fixer.set((await read(id)).sessionId!, {
    state: "turn_ended",
    branch,
    lastMessage: { text, at: new Date(now.getTime() + 1000).toISOString() },
  })
  await pass()
}

const NOTE = {
  what: "Exports have attachments.",
  checked: "A new test.",
  cause: "They were left out.",
}
const DONE = { ...NOTE, part_left: false }

describe("the tools", () => {
  it("pass the catalogue checks, and are the ones the tasks name", async () => {
    expect(
      catalogueProblems(SESSION_TOOLS, { descriptionStarts: USE_THIS_WHEN }),
    ).toEqual([])
    const { tools } = (await rpc("tools/list")) as { tools: { name: string }[] }
    expect(tools.map(({ name }) => name).sort()).toEqual(
      [
        ...new Set([
          ...FIX_END_TOOLS,
          ...PULL_END_TOOLS,
          "answer_chat",
          DOCS_TOOL,
        ]),
      ].sort(),
    )
    const { task } = await running()
    for (const name of FIX_END_TOOLS) expect(task).toContain(name)
    expect(task).toContain(`with the tool ${DOCS_TOOL} of an MCP server`)
  })

  it("give a topic to look up without a key", async () => {
    for (const topic of await topicsHere(test.db)) {
      const { failed, text } = await call(DOCS_TOOL, { topic })
      expect(failed).toBe(false)
      expect(JSON.parse(text)).toEqual({ text: topicText(topic) })
    }
    expect((await call(DOCS_TOOL, { topic: "other" })).failed).toBe(true)
  })

  it("take a code that works for one call", async () => {
    const { key } = await running()
    const given = { reason: "not_a_bug", found: "It is meant so." }
    const { text: code } = await askKeyCall(test.db, key)
    expect(code).toMatch(/^kd_code_/)
    const first = await call("end_without_change", { key: code, ...given })
    expect(first.failed).toBe(false)
    const second = await call("end_without_change", { key: code, ...given })
    expect(second.text).toContain("not valid")
  })

  it.each<[string, (repo: Repo) => unknown]>([
    ["has no .mcp.json", () => {}],
    [
      "names another server",
      ({ fullName }) => setUp(fullName, "https://other.example"),
    ],
    [
      "has one that cannot be read",
      ({ fullName }) =>
        fakes.forge.texts.set(`${fullName}:.mcp.json`, {
          before: null,
          after: "{",
        }),
    ],
    ["is not there to read", () => (fakes.forge.refuseTexts = true)],
  ])("are not named where the repository %s", async (_, prepare) => {
    const { key, task } = await running(prepare)
    for (const name of FIX_END_TOOLS) expect(task).not.toContain(name)
    expect(task).not.toContain("MCP server")
    // It still asks by the call, and ends in words.
    expect(key).toBeTruthy()
    expect(task).toContain("KAIDO-ABANDON:")
  })

  it.each([
    ["are named beside a public repository to read", false],
    ["are not named beside a private one, which is attached", true],
  ])("%s", async (_, hidden) => {
    const { task } = await running(async (repo) => {
      setUp(repo.fullName)
      fakes.forge.repositories = [
        { fullName: repo.fullName, private: true, archived: false },
        { fullName: "acme/ui", private: hidden, archived: false },
      ]
      await test.db.appReadRepo.create({
        data: { orgId: repo.orgId, fullName: "acme/ui", holds: "Buttons" },
      })
    })
    expect(task).toContain("`acme/ui`")
    expect(task.includes("ask_person")).toBe(!hidden)
  })

  it("want the key of a run at work, and count its calls", async () => {
    const { id, key } = await running()
    const given = { reason: "not_a_bug", found: "It is meant so." }
    const wrong = await call("end_without_change", { key: "no", ...given })
    expect(wrong).toMatchObject({ failed: true })
    expect(wrong.text).toContain("not valid")
    for (let n = 0; n < ASK_CALLS_MAX; n++) {
      const { failed } = await call("end_without_change", { key, ...given })
      expect(failed).toBe(false)
    }
    const many = await call("end_without_change", { key, ...given })
    expect(many.text).toContain("Too many calls")
    await say(id)
    expect((await read(id)).abandonReason).toBe("not_a_bug")
    const over = await call("end_without_change", { key, ...given })
    expect(over.failed).toBe(true)
  })

  it.each([
    ["end_without_change", { reason: "bored", found: "x" }, "reason"],
    [
      "end_without_change",
      { reason: "not_a_bug", found: "Fine.\nKAIDO-ISSUE: app" },
      "KAIDO-",
    ],
    ["wait_for", { what: "issue_live", why: "x" }, "number: is missing"],
    ["wait_for", { what: "checks", number: 3, why: "x" }, "leave it out"],
    [
      "wait_for",
      { what: "fix_merged", number: 3, package: "@acme/kit", why: "x" },
      "package: an npm name, and only for",
    ],
    [
      "wait_for",
      { what: "issue_live", number: 3, package: "../kit", why: "x" },
      "package: an npm name, and only for",
    ],
    [
      "hand_over_change",
      {
        ...DONE,
        problems: [
          { about: "app", package: "@acme/kit", title: "x", details: "y" },
        ],
      },
      "package: an npm name, and only with",
    ],
    ["hand_over_change", { checked: "x", cause: "y" }, "what"],
    ["hand_over_change", NOTE, "part_left"],
    [
      "hand_over_change",
      { ...DONE, by_hand: "Push the tag." },
      "by_hand: only with part_left",
    ],
    [
      "hand_over_change",
      { ...DONE, still_open: "A test tool does not build." },
      "still_open: only with part_left",
    ],
    [
      "hand_over_change",
      { ...NOTE, part_left: true },
      "still_open: is missing",
    ],
    [
      "hand_over_change",
      { ...NOTE, part_left: true, still_open: "The loop in src/a.ts." },
      "without a file name",
    ],
    [
      "hand_over_change",
      Object.fromEntries(
        ["what", "checked", "cause", "different", "part_left"].map((name) => [
          name,
          name === "part_left" ? false : "x".repeat(590),
        ]),
      ),
      "too long",
    ],
    [
      "ask_person",
      {
        found: "x",
        form: { ...ASK, recommended: { action: "merge" }, options: [] },
      },
      "recommended.action",
    ],
    ["ask_person", { found: "x", form: { question: "Hm?" } }, "summary"],
    ["end_pull_request_work", { outcome: "leave", why: "x" }, "on an issue"],
    [
      "hand_over_change",
      {
        ...DONE,
        problems: [{ about: "repository", title: "x", details: "y" }],
      },
      "repository",
    ],
    [
      "hand_over_change",
      {
        ...DONE,
        problems: [
          {
            about: "repository",
            repository: "acme/kit",
            title: "x",
            details: "y",
            whole: true,
          },
        ],
      },
      "whole: only with ask_person",
    ],
    [
      "ask_person",
      { found: "x", problems: [{ about: "app", title: "x", details: "y" }] },
      "form: is missing",
    ],
    [
      "hand_over_change",
      {
        ...DONE,
        problems: [{ about: "app", title: "x", details: "y", interface: "z" }],
      },
      "interface: only about repository",
    ],
    ...[{ after: "the other one" }, { after: "this fix", wait: true }].map(
      (wrong): [string, Record<string, unknown>, string] => [
        "hand_over_change",
        {
          ...DONE,
          problems: [
            {
              about: "repository",
              repository: "acme/kit",
              title: "x",
              details: "y",
              ...wrong,
            },
          ],
        },
        "after: `this fix` or an npm name",
      ],
    ),
    [
      "hand_over_change",
      {
        ...DONE,
        problems: [{ about: "app", title: "x", details: "y", aside: true }],
      },
      "aside: only about repository",
    ],
    [
      "hand_over_change",
      {
        ...DONE,
        problems: [{ about: "app", title: "x", details: "y", unsure: true }],
      },
      "unsure: only about repository",
    ],
    [
      "ask_person",
      {
        found: "x",
        form: ASK,
        problems: [{ about: "app", title: "x", details: "y", whole: true }],
      },
      "whole: only with ask_person",
    ],
  ])("%s says what is wrong, and keeps nothing", async (name, args, wrong) => {
    const { id, key } = await running()
    const answer = await call(name, { key, ...args })
    expect(answer.failed).toBe(true)
    expect(answer.text).toContain(wrong)
    const row = await test.db.askKey.findUniqueOrThrow({
      where: { fixRunId: id },
    })
    expect(row).toMatchObject({ said: null, asked: null })
  })
})

describe("a fix", () => {
  it("asks a person, once its turn has ended", async () => {
    const { id, key, issue } = await running()
    const { failed } = await call("ask_person", {
      key,
      found: "The export needs a choice.",
      form: ASK,
      read_repository: "acme/shared",
    })
    expect(failed).toBe(false)
    await pass()
    expect((await read(id)).state).toBe("session_running")
    await say(id)
    expect(await read(id)).toMatchObject({
      state: "paused",
      abandonNote: `The export needs a choice.\nKAIDO-REPOSITORY: acme/shared\n${askLine()}`,
    })
    const cards = await test.db.verdict.findMany({
      where: { issueId: issue.id, state: "awaiting_review" },
    })
    expect(cards.map((row) => row.ask)).toEqual([ASK])
  })

  it("no longer asks when it pushed after that", async () => {
    const { id, key, repo } = await running()
    await call("ask_person", { key, found: "A choice.", form: ASK })
    fakes.forge.branches.add(`${repo.fullName}:${BRANCH}`)
    fakes.forge.pushedAt.set(
      `${repo.fullName}:${BRANCH}`,
      new Date(Date.now() + 60_000),
    )
    await say(id, "I solved it myself.", BRANCH)
    expect(await read(id)).toMatchObject({ branch: BRANCH, abandonNote: null })
  })

  it("hands over its change, and tells of a problem beside it", async () => {
    const { id, key, repo } = await running()
    const { failed, text } = await call("hand_over_change", {
      key,
      ...DONE,
      protected: "None.",
      part_left: true,
      still_open: "Old exports.",
      problems: [
        { about: "app", title: "The import is slow", details: "Tried: it." },
      ],
    })
    expect({ failed, text }).toMatchObject({ failed: false })
    fakes.forge.branches.add(`${repo.fullName}:${BRANCH}`)
    await say(id, "Pushed.", BRANCH)
    expect(await read(id)).toMatchObject({
      branch: BRANCH,
      mergeNote:
        "Protected: None.\nWhat: Exports have attachments.\nChecked: A new test.\nCause: They were left out.\nPart left: yes\nStill open: Old exports.",
    })
    const found = await test.db.fixerFinding.findMany({
      where: { fixRunId: id },
    })
    expect(found.map((row) => row.title)).toEqual(["The import is slow"])
  })

  it("hands over the interface and the order of a change elsewhere", async () => {
    const { id, key, repo } = await running()
    const { failed, text } = await call("hand_over_change", {
      key,
      ...DONE,
      problems: [
        {
          about: "repository",
          repository: "acme/docs",
          title: "Describe the option",
          details: "d".repeat(1990),
          interface: `exportAs({\n  format: "csv",\n})${" // x".repeat(280)}`,
          after: "@acme/kit",
        },
      ],
    })
    expect({ failed, text }).toMatchObject({ failed: false })
    fakes.forge.branches.add(`${repo.fullName}:${BRANCH}`)
    await say(id, "Pushed.", BRANCH)
    const { body } = await test.db.fixerFinding.findFirstOrThrow({
      where: { fixRunId: id },
    })
    expect(body).toMatch(/^After: @acme\/kit\n/)
    expect(body).toContain('Interface:\nexportAs({\n  format: "csv",\n})')
    // Nothing is cut where both are as long as they may be.
    expect(body.endsWith("// x")).toBe(true)
  })

  it("explains why a change needs setup without enabling it", async () => {
    const { key, issue, repo } = await running()
    const kit = await makeRepo(test.db, {
      orgId: repo.orgId,
      appId: issue.appId,
      fixingEnabled: false,
    })
    const { text } = await call("ask_person", {
      key,
      found: "The button comes from the kit.",
      problems: [
        {
          about: "repository",
          repository: kit.fullName,
          title: "Draw the button",
          details: "It comes from there.",
          whole: true,
        },
      ],
    })
    expect(text).toContain("Fixing is off")
    expect(
      (await test.db.repo.findUniqueOrThrow({ where: { id: kit.id } }))
        .fixingEnabled,
    ).toBe(false)
  })

  it("gives its whole issue to another repository", async () => {
    const { id, key, issue, repo } = await running()
    const kit = await makeRepo(test.db, {
      orgId: repo.orgId,
      appId: issue.appId,
    })
    const { failed, text } = await call("ask_person", {
      key,
      found: "Nothing here draws the button.",
      problems: [
        {
          about: "repository",
          repository: kit.fullName,
          title: "Draw the button",
          details: "It comes from there.",
          whole: true,
        },
      ],
    })
    expect({ failed, text }).toMatchObject({ failed: false })
    await say(id)
    expect(await read(id)).toMatchObject({
      state: "abandoned",
      outcome: HANDOVER.ended(kit.fullName),
    })
    expect(await test.db.fixerFinding.count({ where: { fixRunId: id } })).toBe(
      0,
    )
  })

  it("waits for a change elsewhere without a question", async () => {
    const { id, key, issue, repo } = await running()
    const kit = await makeRepo(test.db, {
      orgId: repo.orgId,
      appId: issue.appId,
      private: true,
    })
    await test.db.repo.update({
      where: { id: repo.id },
      data: { private: true },
    })
    const { failed, text } = await call("ask_person", {
      key,
      found: "The kit lacks it.",
      problems: [
        {
          about: "repository",
          repository: kit.fullName,
          title: "Add the option",
          details: "The fix needs it.",
          wait: true,
        },
      ],
    })
    expect({ failed, text }).toMatchObject({ failed: false })
    await say(id)
    const { issueId } = await test.db.fixerFinding.findFirstOrThrow({
      where: { fixRunId: id },
    })
    expect(await read(id)).toMatchObject({
      state: "queued",
      waitingForIssueId: issueId,
    })
  })

  it("no longer waits when it pushed after that", async () => {
    const { id, key, repo } = await running()
    await call("ask_person", {
      key,
      found: "It is slow.",
      problems: [{ about: "app", title: "Slow", details: "So.", wait: true }],
    })
    fakes.forge.branches.add(`${repo.fullName}:${BRANCH}`)
    fakes.forge.pushedAt.set(
      `${repo.fullName}:${BRANCH}`,
      new Date(Date.now() + 60_000),
    )
    await say(id, "I solved it myself.", BRANCH)
    expect(await read(id)).toMatchObject({ branch: BRANCH, abandonNote: null })
  })

  it("tells of what belongs in another repository beside its change", async () => {
    const { id, key, issue, repo } = await running()
    const kit = await makeRepo(test.db, {
      orgId: repo.orgId,
      appId: issue.appId,
    })
    await call("hand_over_change", {
      key,
      ...DONE,
      problems: [
        {
          about: "repository",
          repository: kit.fullName,
          title: "Share the parser",
          details: "Two apps have a copy.",
          aside: true,
        },
      ],
    })
    fakes.forge.branches.add(`${repo.fullName}:${BRANCH}`)
    await say(id, "Pushed.", BRANCH)
    expect(
      await test.db.fixerFinding.findFirstOrThrow({ where: { fixRunId: id } }),
    ).toMatchObject({ repository: kit.fullName, aside: true })
  })

  it("says that a person has to read a change first", async () => {
    const { id, key } = await running()
    await call("hand_over_change", {
      key,
      ...DONE,
      problems: [
        {
          about: "repository",
          repository: "acme/kit",
          title: "Take a limit",
          details: "The parser needs one.",
          unsure: true,
        },
      ],
    })
    const row = await test.db.askKey.findFirstOrThrow({
      where: { fixRunId: id },
    })
    expect(JSON.stringify(row.said)).toContain("Unsure: yes")
  })

  it("names the package that it needs a new version of", async () => {
    const { id, key } = await running()
    const said = async () =>
      (await test.db.askKey.findFirstOrThrow({ where: { fixRunId: id } })).said
    await call("wait_for", {
      key,
      what: "issue_live",
      number: 12,
      package: "@acme/kit",
      why: "Not on npm yet.",
    })
    expect(JSON.stringify(await said())).toContain(
      "KAIDO-WAIT: 12 live in @acme/kit",
    )
    await call("ask_person", {
      key,
      found: "The kit lacks it.",
      form: ASK,
      problems: [
        {
          about: "repository",
          repository: "acme/kit",
          package: "@acme/kit",
          title: "Add the option",
          details: "The page sets it.",
          wait: true,
        },
      ],
    })
    expect(JSON.stringify(await said())).toContain("Package: @acme/kit")
  })

  it("waits for a pull request", async () => {
    const { id, key } = await running()
    await call("wait_for", {
      key,
      what: "pull_request",
      number: 12,
      why: "It has the same change.",
    })
    await say(id)
    expect(await read(id)).toMatchObject({
      state: "queued",
      waitingForPull: 12,
      waitNote: "It has the same change.",
    })
  })

  it("is held to its newest words", async () => {
    const { id, key } = await running()
    await call("end_without_change", { key, reason: "not_a_bug", found: "A." })
    await say(id, "KAIDO-ABANDON: already_fixed\nIt is in main.")
    expect((await read(id)).abandonReason).toBe("already_fixed")
  })

  it("ends too when it is still reported as working", async () => {
    const { id, key } = await running()
    await call("end_without_change", { key, reason: "not_a_bug", found: "A." })
    fakes.fixer.set((await read(id)).sessionId!, {
      state: "working",
      lastMessage: {
        text: "Done.",
        at: new Date(now.getTime() + 1000).toISOString(),
      },
    })
    await pass()
    expect((await read(id)).state).toBe("session_running")
    await pass(11)
    expect((await read(id)).abandonReason).toBe("not_a_bug")
  })

  it("does not end by a call from before it was told something", async () => {
    const { id, key } = await running()
    await call("end_without_change", { key, reason: "not_a_bug", found: "A." })
    await test.db.fixRun.update({
      where: { id },
      data: { toldConfidentialAt: new Date(Date.now() + 1000) },
    })
    await say(id)
    expect((await read(id)).abandonReason).toBeNull()
  })
})

describe("a pull request run", () => {
  const bench = pullBench(
    () => test,
    () => fakes,
  )

  async function atWork(tools = true) {
    bench.reset()
    const repo = await bench.repo()
    if (tools) setUp(repo.fullName)
    bench.open(repo.fullName, 1)
    await requestMerge(test.db, {
      orgId: repo.orgId,
      repoId: repo.id,
      number: 1,
      head: "sha:topic-1",
      base: "main",
      fix: true,
      acceptNoChecks: false,
      by: "Sam",
      mcp: false,
      now: bench.now(),
    })
    await bench.pass()
    const run = await bench.run(repo.id)
    const { task } = fakes.fixer.sessions.get(run.sessionId!)!.run
    for (const name of PULL_END_TOOLS) {
      expect(task.includes(name)).toBe(tools)
    }
    const end = async () => {
      fakes.fixer.set(run.sessionId!, {
        state: "turn_ended",
        lastMessage: { text: "Done." },
      })
      await bench.pass()
      return bench.run(repo.id)
    }
    return { key: (await keyIn(task))!, end }
  }

  it("is told of no tools that it lacks", async () => {
    expect((await atWork(false)).key).toBeTruthy()
  })

  it("asks a person with its own choices", async () => {
    const { key, end } = await atWork()
    const form = {
      summary: "The runner needs a new key.",
      question: "Renew the key?",
      recommended: { action: "fix" },
      options: [],
    }
    const given = { key, found: "The key has expired." }
    const wrong = await call("ask_person", { ...given, form: ASK })
    expect(wrong.text).toContain("recommended.action")
    expect((await call("ask_person", { ...given, form })).failed).toBe(false)
    expect(await end()).toMatchObject({
      blockedOn: "The key has expired.",
      ask: form,
    })
  })

  it("says why it should be closed", async () => {
    const { key, end } = await atWork()
    const verdict = { key, outcome: "verdict_close", why: "Out of date." }
    const wrong = await call("end_pull_request_work", verdict)
    expect(wrong.text).toContain("asks for no verdict")
    const issueTool = await call("hand_over_change", { key, ...DONE })
    expect(issueTool.text).toContain("pull request")
    const { failed } = await call("end_pull_request_work", {
      key,
      outcome: "close_ask",
      why: "The base has the change.",
    })
    expect(failed).toBe(false)
    expect((await end()).closeWhy).toBe("The base has the change.")
  })

  it.each([
    ["pushed", { note: NOTE }],
    ["leave", { why: "Not worth it." }],
    ["close_sure", { why: "All of it is in the base." }],
    ["step_first", { why: "Move the data first.", note: NOTE }],
    ["hold_update", { why: "The plugin has to support it first." }],
    ["ignore_update", { why: "It drops a format in use." }],
  ])("can end with %s", async (outcome, args) => {
    const { key } = await atWork()
    const answer = await call("end_pull_request_work", {
      key,
      outcome,
      ...args,
    })
    expect(answer).toMatchObject({ failed: false })
  })

  it("gives a verdict where its task asks for one", async () => {
    const { key } = await atWork()
    await test.db.pullRun.updateMany({ data: { judging: true, merge: false } })
    const given = { key, why: "The rule says so." }
    const left = { ...given, outcome: "leave" }
    expect((await call("end_pull_request_work", left)).text).toContain(
      "asks for a verdict",
    )
    const merge = { ...given, outcome: "verdict_merge" }
    expect((await call("end_pull_request_work", merge)).failed).toBe(false)
    const row = await test.db.askKey.findFirstOrThrow()
    expect(row.said).toBe("KAIDO-VERDICT: merge\nThe rule says so.")
  })

  it("takes a verdict to wait only with its moment", async () => {
    const { key } = await atWork()
    await test.db.pullRun.updateMany({ data: { judging: true, merge: false } })
    const wait = { key, why: "A day old by then.", outcome: "verdict_wait" }
    for (const args of [
      wait,
      { ...wait, until: "tomorrow" },
      { ...wait, outcome: "verdict_merge", until: "2027-01-02T11:24Z" },
    ]) {
      expect((await call("end_pull_request_work", args)).text).toContain(
        "until:",
      )
    }
    const until = "2027-01-02T11:24Z"
    const given = await call("end_pull_request_work", { ...wait, until })
    expect(given.failed).toBe(false)
    const row = await test.db.askKey.findFirstOrThrow()
    expect(row.said).toBe(`KAIDO-VERDICT: wait ${until}\nA day old by then.`)
  })
})
