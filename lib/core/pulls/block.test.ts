import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { handleForgeWebhook } from "@/lib/core/forge/webhook"
import { tick as readPulls } from "@/lib/core/pulls/read"
import { signBody } from "@/lib/core/security/hmac"
import { createTestDb, type TestDb } from "@/test/db"
import { makeAdmin, makeGithubApp } from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"
import { mcpCall } from "@/test/mcp"
import { ciCheck, pullBench } from "@/test/pulls"

import { failuresOf } from "./failures"
import { listOpenPulls } from "./list"
import { requestMerge, type MergeInput } from "./merge"

const CI = ".github/workflows/ci.yml"
const STEPS = [
  { url: expect.stringContaining("/settings/apps/kaido-test/permissions") },
  { url: expect.stringContaining("/settings/installations/99") },
]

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

/** A pull request that changes a workflow, green unless said otherwise. */
async function setUp({
  files = [CI],
  checks = [ciCheck("passed")],
  repo: data = {},
  ...pull
}: Parameters<typeof bench.open>[2] & {
  files?: string[]
  repo?: Parameters<typeof bench.repo>[0]
} = {}): Promise<Repo> {
  const repo = await bench.repo({ requiredChecks: ["test"], ...data })
  bench.open(repo.fullName, 1, { checks, ...pull })
  fakes.forge.patches.set(
    `${repo.fullName}#1`,
    files.map((path) => ({ path, patch: null })),
  )
  return repo
}

const press = (repo: Repo, extra: Partial<MergeInput> = {}) =>
  requestMerge(test.db, {
    orgId: repo.orgId,
    repoId: repo.id,
    number: 1,
    head: "sha:topic-1",
    base: "main",
    fix: false,
    acceptNoChecks: false,
    by: "Kim",
    mcp: false,
    now: bench.now(),
    ...extra,
  })

async function card(repo: Repo) {
  await readPulls(test.db, bench.now())
  const { items } = await listOpenPulls(test.db, repo.orgId, {}, bench.now())
  return items[0]!
}

const merges = () => bench.calls("mergePullRequest")
const permission = { code: "permission", steps: STEPS }

describe("a workflow change without the permission", () => {
  beforeEach(() => {
    fakes.forge.workflows = false
  })

  it("comes to the person after one try, and no fixer starts", async () => {
    const repo = await setUp()
    const pressed = await press(repo)
    expect(pressed).toMatchObject({
      ok: true,
      block: { ...permission, why: expect.stringContaining("(ci.yml)") },
    })
    await bench.pass(20)
    expect(merges()).toHaveLength(1)
    expect(bench.sessions()).toEqual([])
    const run = await bench.run(repo.id)
    expect(run.state).toBe("checking")
    expect(failuresOf(run)).toEqual([])
    expect(await card(repo)).toMatchObject({
      needsYou: true,
      ready: false,
      ask: null,
      block: { ...permission, then: "Kaido then merges it by itself." },
    })
  })

  it("does not try again at another press, nor ask the fixer", async () => {
    const repo = await setUp()
    await press(repo)
    expect(await press(repo, { fix: true })).toMatchObject({
      ok: true,
      already: true,
      block: permission,
    })
    expect(merges()).toHaveLength(1)
    expect(bench.sessions()).toEqual([])
  })

  it("merges by itself once the permission is accepted", async () => {
    const repo = await setUp()
    await press(repo)
    fakes.forge.workflows = true
    await bench.pass(11)
    expect((await bench.run(repo.id)).state).toBe("merged")
    expect(merges()).toHaveLength(2)
  })

  it("goes on at once when somebody checks again", async () => {
    const repo = await setUp()
    const caller = { db: test.db, admin: await makeAdmin(test.db) }
    const check = () =>
      mcpCall(caller, "check_workflow_permission", { repositoryId: repo.id })
    await press(repo)
    expect((await check()).structuredContent).toEqual({ allowed: false })
    expect((await bench.run(repo.id)).state).toBe("checking")
    fakes.forge.workflows = true
    expect((await check()).structuredContent).toEqual({ allowed: true })
    expect((await bench.run(repo.id)).state).toBe("merged")
  })

  it("goes on when GitHub says that an owner accepted it", async () => {
    await makeGithubApp(test.db)
    const repo = await setUp()
    await press(repo)
    fakes.forge.workflows = true
    const { installationId } = await test.db.forgeConnection.findFirstOrThrow()
    const rawBody = JSON.stringify({
      action: "new_permissions_accepted",
      installation: { id: Number(installationId) },
    })
    await handleForgeWebhook(test.db, {
      provider: "github",
      rawBody,
      now: bench.now(),
      headers: new Headers({
        "x-github-event": "installation",
        "x-github-delivery": "accepted",
        "x-hub-signature-256": signBody("test-secret", rawBody),
      }),
    })
    await bench.pass()
    expect((await bench.run(repo.id)).state).toBe("merged")
  })

  it("is said before the press, for anybody's pull request", async () => {
    const repo = await setUp({ author: "renovate[bot]" })
    await card(repo)
    expect(await card(repo)).toMatchObject({
      ready: false,
      needsYou: true,
      ask: null,
      block: { ...permission, then: "Then you can merge it here." },
    })
    expect(merges()).toEqual([])
  })

  it("keeps nothing else back", async () => {
    const repo = await setUp({ files: [".github/dependabot.yml", "a.ts"] })
    await card(repo)
    expect(await card(repo)).toMatchObject({ ready: true, block: null })
    expect(await press(repo)).toMatchObject({ state: "merged", block: null })
    expect(merges()[0]?.args[2]).toMatchObject({ workflows: false })
  })

  it("says the same over MCP, for the list and for the run", async () => {
    const repo = await setUp()
    const caller = { db: test.db, admin: await makeAdmin(test.db) }
    await press(repo)
    await readPulls(test.db, bench.now())
    const { id } = await bench.run(repo.id)
    const run = await mcpCall(caller, "get_pull_run", { runId: id })
    const list = await mcpCall(caller, "list_pull_requests", {})
    const { block } = (run.structuredContent as { run: { block: object } }).run
    expect(block).toMatchObject(permission)
    expect(list.structuredContent).toMatchObject({ pullRequests: [{ block }] })
  })

  it("holds the fixer's commits until then, and adds them after", async () => {
    fakes.forge.guardsBranches = true
    const repo = await setUp({ checks: [ciCheck("failed")] })
    await press(repo, { fix: true })
    await bench.pass()
    const { sha } = await bench.push(repo.id, { files: [CI] })
    await bench.pass()
    expect(await card(repo)).toMatchObject({
      block: { ...permission, then: expect.stringContaining("commits") },
    })
    expect(fakes.forge.heads.get(`${repo.fullName}:topic-1`)).not.toBe(sha)
    fakes.forge.workflows = true
    await bench.pass(11)
    expect(fakes.forge.heads.get(`${repo.fullName}:topic-1`)).toBe(sha)
    await bench.pass(3)
    // The person has not seen what it changed there.
    expect(await bench.run(repo.id)).toMatchObject({
      state: "passed",
      protectedFiles: [CI],
    })
    expect(merges()).toEqual([])
  })
})

it("merges a workflow change at one press, with the permission", async () => {
  const repo = await setUp()
  expect(await press(repo)).toMatchObject({ state: "merged", block: null })
  expect(merges()).toMatchObject([
    { args: [1, "sha:topic-1", { workflows: true }] },
  ])
})

describe("where workflow changes are merged on GitHub", () => {
  const off = { mergeWorkflows: false }

  it("says so with the way there, and refuses the press", async () => {
    const repo = await setUp({ repo: off, files: [".github/CODEOWNERS"] })
    await card(repo)
    expect(await card(repo)).toMatchObject({
      ready: false,
      ask: null,
      block: {
        code: "switched_off",
        why: expect.stringContaining("(CODEOWNERS)"),
        steps: [{ url: expect.stringContaining(`setup=${repo.id}`) }],
        pullUrl: `https://github.com/${repo.fullName}/pull/1`,
      },
    })
    const refused = await press(repo)
    expect(!refused.ok && refused.message).toContain("Merge it on GitHub")
    expect(merges()).toEqual([])
  })

  it("still has a red one fixed, and then leaves it", async () => {
    const repo = await setUp({ repo: off, checks: [ciCheck("failed")] })
    await card(repo)
    expect(await card(repo)).toMatchObject({
      block: null,
      onGithub: true,
      ask: { question: "May the fixer put it right?" },
    })
    await press(repo, { fix: true })
    await bench.pass()
    await bench.push(repo.id)
    await bench.pass()
    await bench.pass(3)
    expect(await bench.run(repo.id)).toMatchObject({
      state: "passed",
      outcome: expect.stringContaining("merged on GitHub"),
    })
    expect(merges()).toEqual([])
  })

  it("does not touch others", async () => {
    const repo = await setUp({ repo: off, files: ["a.ts"] })
    expect(await press(repo)).toMatchObject({ state: "merged" })
  })
})

describe("another refusal", () => {
  it("keeps GitHub's own words, and may be tried again", async () => {
    const said = "Merge commits are not allowed on this repository."
    const repo = await setUp({ files: ["a.ts"] })
    fakes.forge.refuseMerge = true
    fakes.forge.refusal = { code: "INVALID", said }
    await press(repo)
    await bench.pass(3)
    expect(await card(repo)).toMatchObject({ block: { code: "unknown", said } })
    fakes.forge.refuseMerge = false
    await press(repo, { fix: true })
    await bench.pass()
    await bench.pass(3)
    expect((await bench.run(repo.id)).state).toBe("merged")
  })

  it("waits for a review that a rule asks for", async () => {
    const repo = await setUp({ files: ["a.ts"], blocked: true })
    await press(repo)
    expect(await card(repo)).toMatchObject({
      block: { code: "forge_rule", said: null },
    })
    await bench.pass(11)
    expect(merges()).toEqual([])
    fakes.forge.openPulls.get(`${repo.fullName}#1`)!.blocked = false
    await bench.pass(11)
    expect((await bench.run(repo.id)).state).toBe("merged")
  })
})
