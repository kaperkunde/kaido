import { ok } from "@kaperkunde/next-kit"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { executeAction, type ActionCtx } from "@/lib/core/contracts/action"
import { createTestDb, type TestDb } from "@/test/db"
import { finishFixerLogin, startFixerLogin } from "@/lib/core/fix/connection"
import {
  makeAdmin,
  makeApp,
  makeConnection,
  makeIssue,
  makeRepo,
} from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"

import {
  getFixerStatus,
  getFixSetup,
  reproduceBug,
  updateFixSetup,
} from "./fix"

let test: TestDb
let ctx: ActionCtx
let fakes: ReturnType<typeof useFakes>

beforeAll(async () => {
  test = await createTestDb()
})
afterAll(() => test.close())
beforeEach(() => {
  resetOverrides()
  fakes = useFakes()
})

async function setUp(provider: "github" | "forgejo" = "github") {
  const app = await makeApp(test.db)
  const connection = await makeConnection(test.db, {
    orgId: app.orgId,
    provider,
  })
  const repo = await makeRepo(test.db, {
    appId: app.id,
    connectionId: connection.id,
    fixingEnabled: false,
  })
  const admin = await makeAdmin(test.db)
  ctx = { db: test.db, admin, orgId: app.orgId, now: new Date() }
  fakes.forge.branches.add(`${repo.fullName}:main`)
  return { app, repo }
}

const on = (repoId: string, over: Record<string, unknown> = {}) =>
  executeAction(updateFixSetup, ctx, {
    repoId,
    enabled: true,
    strategy: "pr",
    baseBranch: "main",
    ...over,
  })

describe("fix setup", () => {
  it("has red/green off until it is ticked", async () => {
    const { repo } = await setUp()
    const boxes = async () => {
      const found = await executeAction(getFixSetup, ctx, { repoId: repo.id })
      if (!found.ok) throw new Error(found.message)
      const { redGreen, onlyReproduced } = found.repos[0]!
      return { redGreen, onlyReproduced }
    }
    expect(await boxes()).toEqual({ redGreen: false, onlyReproduced: false })
    await on(repo.id, { redGreen: true, onlyReproduced: true })
    expect(await boxes()).toEqual({ redGreen: true, onlyReproduced: true })
    // Left out: as it is.
    await on(repo.id)
    expect(await boxes()).toEqual({ redGreen: true, onlyReproduced: true })
    // The second box means nothing without the first.
    await on(repo.id, { redGreen: false })
    expect(await boxes()).toEqual({ redGreen: false, onlyReproduced: false })
  })

  it("suggests protected paths, and saves what is chosen", async () => {
    const { app, repo } = await setUp()
    expect(
      await executeAction(getFixSetup, ctx, { appId: app.id }),
    ).toMatchObject({
      ok: true,
      repos: [{ enabled: false, protectedPaths: expect.any(Array) }],
      fixer: { state: "ready" },
    })
    expect(await on(repo.id, { protectedPaths: ["infra/**"] })).toMatchObject({
      ok: true,
    })
    expect(
      await test.db.repo.findUniqueOrThrow({ where: { id: repo.id } }),
    ).toMatchObject({ fixingEnabled: true, protectedPaths: ["infra/**"] })
  })

  it("keeps who merges workflow changes, and fixes without that permission", async () => {
    const { repo } = await setUp()
    fakes.forge.verifyAccess = async () =>
      ok({ defaultBranch: "main", missing: ["workflows"] })
    await test.db.forgeConnection.update({
      where: { id: repo.connectionId },
      data: { mayWorkflows: false },
    })
    const read = async () => {
      const found = await executeAction(getFixSetup, ctx, { repoId: repo.id })
      return found.ok && found.repos[0]
    }
    expect(await read()).toMatchObject({
      mergeWorkflows: true,
      workflowPermission: { missing: true, steps: [{}, {}] },
    })
    expect(await on(repo.id, { mergeWorkflows: false })).toMatchObject({
      ok: true,
    })
    await on(repo.id)
    expect(await read()).toMatchObject({ enabled: true, mergeWorkflows: false })
    // Judging them is off by default, and only for ones Kaido may merge.
    await on(repo.id, { judgeWorkflows: true })
    expect(await read()).toMatchObject({ judgeWorkflows: false })
    await on(repo.id, { mergeWorkflows: true, judgeWorkflows: true })
    await on(repo.id)
    expect(await read()).toMatchObject({ judgeWorkflows: true })
  })

  it("changes nothing that is left out, and clears what is given empty", async () => {
    const { repo } = await setUp()
    fakes.forge.branches.add(`${repo.fullName}:dev`)
    const saved = () =>
      test.db.repo.findUniqueOrThrow({ where: { id: repo.id } })
    await on(repo.id, {
      strategy: "merge_dev",
      targetBranch: "dev",
      rulesChooseDelivery: true,
      redGreen: true,
      onlyReproduced: true,
      requiredChecks: ["test"],
      protectedPaths: ["infra/**"],
      environmentId: "env_1",
      instructions: "Offer it upstream too.",
    })
    const before = { ...(await saved()), updatedAt: null }

    // Merging still works with the branch that is stored.
    expect(await on(repo.id, { strategy: "merge_dev" })).toMatchObject({
      ok: true,
    })
    expect({ ...(await saved()), updatedAt: null }).toEqual(before)
    // Also through a strategy that has no use for the branch, and while off.
    await on(repo.id, { enabled: false, strategy: "branch_only" })
    await on(repo.id, { strategy: "merge_dev" })
    expect({ ...(await saved()), updatedAt: null }).toEqual(before)

    await on(repo.id, {
      targetBranch: null,
      protectedPaths: [],
      environmentId: null,
    })
    expect(await saved()).toMatchObject({
      targetBranch: null,
      protectedPaths: [],
      fixerEnvironmentId: null,
    })
  })

  it("turns on with the protected paths it showed when they are left out", async () => {
    const { repo } = await setUp()
    const shown = await executeAction(getFixSetup, ctx, { repoId: repo.id })
    if (!shown.ok) throw new Error(shown.message)
    const { protectedPaths } = shown.repos[0]!
    expect(protectedPaths).toContain(".github/**")
    await on(repo.id)
    expect(
      await test.db.repo.findUniqueOrThrow({ where: { id: repo.id } }),
    ).toMatchObject({ fixingEnabled: true, protectedPaths })
  })

  it("keeps the required checks when they are left out", async () => {
    const { repo } = await setUp()
    const saved = async () =>
      (await test.db.repo.findUniqueOrThrow({ where: { id: repo.id } }))
        .requiredChecks
    await on(repo.id, { requiredChecks: ["test"] })
    await on(repo.id)
    expect(await saved()).toEqual(["test"])
    await on(repo.id, { requiredChecks: [] })
    expect(await saved()).toEqual([])
  })

  it("refuses Forgejo, a missing permission and a missing branch", async () => {
    const forgejo = await setUp("forgejo")
    expect(await on(forgejo.repo.id)).toMatchObject({
      ok: false,
      message: expect.stringContaining("Forgejo"),
    })

    const { repo } = await setUp()
    expect(
      await on(repo.id, { strategy: "merge_dev", targetBranch: "dev" }),
    ).toMatchObject({ ok: false, field: "targetBranch" })
    expect(await on(repo.id, { strategy: "merge_dev" })).toMatchObject({
      ok: false,
      field: "targetBranch",
    })

    fakes.forge.verifyAccess = async () => ({
      ok: true,
      defaultBranch: "main",
      missing: ["pull_requests: write"],
    })
    expect(await on(repo.id)).toMatchObject({ ok: false, code: "FORBIDDEN" })
  })

  it("turns on for an empty repository, which has no branch yet", async () => {
    const { repo } = await setUp()
    fakes.forge.branches.clear()
    // Only the default branch can come with the first commit.
    for (const over of [
      { baseBranch: "trunk" },
      { strategy: "merge_dev", targetBranch: "dev" },
    ]) {
      expect(await on(repo.id, over)).toMatchObject({ ok: false })
    }
    expect(await on(repo.id)).toMatchObject({ ok: true })
    expect(
      await test.db.repo.findUniqueOrThrow({ where: { id: repo.id } }),
    ).toMatchObject({ fixingEnabled: true, baseBranch: "main" })
  })

  it("keeps the rules' say when it is left out, and a branch for them", async () => {
    const { repo } = await setUp()
    fakes.forge.branches.add(`${repo.fullName}:dev`)
    const saved = () =>
      test.db.repo.findUniqueOrThrow({ where: { id: repo.id } })

    // A pr repository keeps a branch only while the rules may choose.
    await on(repo.id, { targetBranch: "dev" })
    expect(await saved()).toMatchObject({
      rulesChooseDelivery: false,
      targetBranch: null,
    })
    expect(
      await on(repo.id, { rulesChooseDelivery: true, targetBranch: "nope" }),
    ).toMatchObject({ ok: false, field: "targetBranch" })
    await on(repo.id, { rulesChooseDelivery: true, targetBranch: "dev" })
    await on(repo.id, { targetBranch: "dev" })
    expect(await saved()).toMatchObject({
      rulesChooseDelivery: true,
      targetBranch: "dev",
    })
    expect(
      await executeAction(getFixSetup, ctx, { repoId: repo.id }),
    ).toMatchObject({ repos: [{ rulesChooseDelivery: true }] })
    await on(repo.id, { rulesChooseDelivery: false, targetBranch: "dev" })
    expect(await saved()).toMatchObject({ targetBranch: null })
  })

  it("reproduces only in the organization at hand", async () => {
    const other = await setUp()
    const theirs = await makeIssue(test.db, {
      appId: other.app.id,
      kind: "bug",
      lastReviewedAt: new Date(),
    })
    const { app } = await setUp()
    const ask = (input: Record<string, unknown>) =>
      executeAction(reproduceBug, ctx, { number: theirs.number, ...input })
    // The number is theirs alone.
    expect(await ask({})).toMatchObject({ ok: false, code: "NOT_FOUND" })
    // The number is ours, the repository is theirs.
    const ours = await makeIssue(test.db, {
      appId: app.id,
      kind: "bug",
      lastReviewedAt: new Date(),
    })
    await test.db.repo.update({
      where: { id: other.repo.id },
      data: { fixingEnabled: true },
    })
    expect(
      await ask({ number: ours.number, repoId: other.repo.id }),
    ).toMatchObject({ ok: false, code: "NOT_FOUND" })
    expect(await test.db.fixRun.count()).toBe(0)
  })

  it("keeps instructions for the fixer until they are changed", async () => {
    const { repo } = await setUp()
    const read = async () =>
      executeAction(getFixSetup, ctx, { repoId: repo.id })
    expect(await read()).toMatchObject({ repos: [{ instructions: "" }] })

    await on(repo.id, { instructions: "  Offer it upstream too.\n" })
    expect(await read()).toMatchObject({
      repos: [{ instructions: "Offer it upstream too." }],
    })
    // Left out: unchanged.
    await on(repo.id)
    expect(await read()).toMatchObject({
      repos: [{ instructions: "Offer it upstream too." }],
    })
    expect(await on(repo.id, { instructions: "x".repeat(4001) })).toMatchObject(
      { ok: false, field: "instructions" },
    )
    expect(await on(repo.id, { instructions: "x".repeat(4000) })).toMatchObject(
      { ok: true },
    )
    await on(repo.id, { instructions: "" })
    expect(await read()).toMatchObject({ repos: [{ instructions: "" }] })
  })

  it("does not reach another organization's repository", async () => {
    const other = await setUp()
    await setUp()
    expect(await on(other.repo.id)).toMatchObject({
      ok: false,
      code: "NOT_FOUND",
    })
  })
})

describe("the fixer sign-in", () => {
  it("goes from signed out, through the link and the code, to ready", async () => {
    await setUp()
    fakes.fixer.signedIn = false
    expect(await executeAction(getFixerStatus, ctx, {})).toMatchObject({
      fixer: { state: "signed_out" },
    })
    expect(await startFixerLogin(test.db)).toMatchObject({
      ok: true,
      url: "https://fixer.example/login",
    })
    expect(await executeAction(getFixerStatus, ctx, {})).toMatchObject({
      fixer: { loginUrl: "https://fixer.example/login" },
    })
    expect(
      await finishFixerLogin(test.db, "wrong-code", ctx.now),
    ).toMatchObject({ ok: false })
    expect(await finishFixerLogin(test.db, "good-code", ctx.now)).toMatchObject(
      { ok: true, state: "ready" },
    )
    const row = await test.db.fixerConnection.findUniqueOrThrow({
      where: { id: "install" },
    })
    expect(row.loginUrl).toBeNull()
    expect(JSON.stringify(row)).not.toContain("good-code")
  })

  it("says when the fixer does not answer", async () => {
    await setUp()
    fakes.fixer.down = true
    expect(await executeAction(getFixerStatus, ctx, {})).toMatchObject({
      fixer: { state: "unreachable" },
    })
  })
})
