import { afterAll, beforeAll, expect, it, vi } from "vitest"

import {
  updateGeneralInstructions,
  updateFixSetup,
} from "@/lib/core/actions/fix"
import { createOrganization } from "@/lib/core/actions/orgs"
import { updatePullRule } from "@/lib/core/actions/pulls"
import { updateAppRules, updateOrgRules } from "@/lib/core/actions/review"
import { listRuleChanges, undoRules } from "@/lib/core/actions/rules"
import {
  executeAction,
  type ActionCtx,
  type AnyAction,
} from "@/lib/core/contracts/action"
import { createTestDb, type TestDb } from "@/test/db"
import {
  makeAdmin,
  makeApp,
  makeConnection,
  makeOrg,
  makeRepo,
} from "@/test/factories"
import { mcpCall } from "@/test/mcp"

vi.mock("@/lib/server/auth", () => ({ getAuth: () => undefined }))

let test: TestDb
beforeAll(async () => {
  test = await createTestDb()
})
afterAll(() => test.close())

async function setUp() {
  const admin = await makeAdmin(test.db, { name: "Ada" })
  const org = await makeOrg(test.db, { rules: "Old." })
  const app = await makeApp(test.db, { orgId: org.id })
  const ctx: ActionCtx = {
    db: test.db,
    admin,
    orgId: org.id,
    now: new Date(),
  }
  const run = async (action: AnyAction, input: unknown) => {
    const result = await executeAction(action, ctx, input)
    if (!result.ok) throw new Error(result.message)
    return result
  }
  const changes = async (input: object = {}) => {
    const result = await executeAction(listRuleChanges, ctx, input)
    if (!result.ok) throw new Error(result.message)
    return result
  }
  return { admin, org, app, ctx, run, changes }
}

it("keeps the text from before, and who changed it", async () => {
  const { org, run, changes } = await setUp()
  await run(updateOrgRules, { rules: "New." })
  await run(updateOrgRules, { rules: "New." })
  const { changes: kept } = await changes()
  expect(kept).toMatchObject([
    {
      kind: "triage",
      app: null,
      repository: null,
      by: "Ada",
      viaMcp: false,
      client: null,
      before: "Old.",
      after: "New.",
      inForce: true,
      canUndo: true,
    },
  ])
  await run(undoRules, { changeId: kept[0]!.id })
  const now = await test.db.organization.findUnique({ where: { id: org.id } })
  expect(now?.rules).toBe("Old.")
  const after = await changes()
  expect(after.changes).toMatchObject([
    { before: "New.", after: "Old.", undoOf: kept[0]!.id, canUndo: true },
    { before: "Old.", after: "New.", inForce: false, canUndo: false },
  ])
  // Twice is once.
  await run(undoRules, { changeId: kept[0]!.id })
  expect((await changes()).changes).toHaveLength(2)
})

it("keeps each text apart, and undoes only its own", async () => {
  const { org, app, run, changes } = await setUp()
  const connection = await makeConnection(test.db, { orgId: org.id })
  const repo = await makeRepo(test.db, {
    appId: app.id,
    connectionId: connection.id,
  })
  const setup = { repoId: repo.id, enabled: false, strategy: "pr" }
  await run(updateAppRules, { app: app.slug, rules: "App." })
  await run(updateGeneralInstructions, { instructions: "General." })
  await run(updateFixSetup, {
    ...setup,
    baseBranch: "main",
    instructions: "One.\r\nTwo.",
  })
  // Left out, or only other line ends: no change.
  await run(updateFixSetup, { ...setup, baseBranch: "main" })
  await run(updateFixSetup, {
    ...setup,
    baseBranch: "main",
    instructions: "One.\nTwo.",
  })
  await run(updatePullRule, { rule: "Pulls.", enabled: false })
  await run(updatePullRule, { enabled: true })
  await run(updatePullRule, { app: app.slug, rule: "App pulls." })

  const all = (await changes()).changes
  expect(
    all.map(({ kind, app, repository, after }) => [
      kind,
      app?.slug ?? repository,
      after,
    ]),
  ).toEqual([
    ["pulls", app.slug, "App pulls."],
    ["pulls", null, "Pulls."],
    ["fixer", repo.fullName, "One.\nTwo."],
    ["fixer", null, "General."],
    ["triage", app.slug, "App."],
  ])
  expect((await changes({ app: app.slug })).changes).toHaveLength(2)
  expect((await changes({ repoId: repo.id })).changes).toHaveLength(1)
  expect((await changes({ kind: "fixer" })).changes).toHaveLength(2)

  for (const change of all) await run(undoRules, { changeId: change.id })
  expect(
    await test.db.organization.findUnique({ where: { id: org.id } }),
  ).toMatchObject({
    rules: "Old.",
    fixInstructions: "",
    pullRule: "",
    pullCare: true,
  })
  expect(await test.db.app.findUnique({ where: { id: app.id } })).toMatchObject(
    { rules: "", pullRule: "" },
  )
  expect(
    await test.db.repo.findUnique({ where: { id: repo.id } }),
  ).toMatchObject({ fixerInstructions: "" })
})

it("goes back past later changes, and reads on from the last one", async () => {
  const { org, run, changes } = await setUp()
  for (const rules of ["1", "2", "3"]) await run(updateOrgRules, { rules })
  const first = await changes({ limit: 2 })
  expect(first.changes.map((change) => change.after)).toEqual(["3", "2"])
  const rest = await changes({ limit: 2, after: first.next })
  expect(rest.changes.map((change) => change.after)).toEqual(["1"])
  expect(rest.next).toBeNull()
  await run(undoRules, { changeId: rest.changes[0]!.id })
  const now = await test.db.organization.findUnique({ where: { id: org.id } })
  expect(now?.rules).toBe("Old.")
})

it("has the rules a new organization starts with", async () => {
  const { run, ctx } = await setUp()
  const { organization } = (await run(createOrganization, {
    name: "Second",
    rules: "First.",
  })) as unknown as { organization: { id: string } }
  const listed = await executeAction(
    listRuleChanges,
    { ...ctx, orgId: organization.id },
    {},
  )
  expect(listed).toMatchObject({
    changes: [{ before: "", after: "First.", by: "Ada" }],
  })
})

it("does not reach another organization's changes", async () => {
  const mine = await setUp()
  const other = await setUp()
  await other.run(updateOrgRules, { rules: "Theirs." })
  const [change] = (await other.changes()).changes
  expect((await mine.changes()).changes).toEqual([])
  expect(
    await executeAction(undoRules, mine.ctx, { changeId: change!.id }),
  ).toMatchObject({ ok: false, code: "NOT_FOUND" })
})

it("names the agent over MCP", async () => {
  const { admin, org, changes } = await setUp()
  await test.db.oauthClient.create({
    data: { id: "c", clientId: "agent", name: "Agent", redirectUris: "[]" },
  })
  const token = await test.db.adminToken.create({
    data: { name: "CI", prefix: "x", tokenHash: "x", userId: admin.id },
  })
  const clients = ["agent", `admin-token:${token.id}`, "gone"]
  for (const clientId of clients) {
    await mcpCall({ db: test.db, admin, clientId }, "update_org_rules", {
      organization: org.slug,
      rules: clientId,
    })
  }
  expect(
    (await changes()).changes.map(({ viaMcp, client }) => [viaMcp, client]),
  ).toEqual([
    [true, null],
    [true, "CI"],
    [true, "Agent"],
  ])
})
