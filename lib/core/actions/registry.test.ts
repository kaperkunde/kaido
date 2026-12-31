import { readdir } from "node:fs/promises"
import path from "node:path"

import { USE_THIS_WHEN, catalogueProblems } from "@kaperkunde/mcp/testing"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

import type { AnyAction } from "@/lib/core/contracts/action"
import { toolFor } from "@/lib/core/mcp"
import { createTestDb, type TestDb } from "@/test/db"
import { makeAdmin, makeOrg } from "@/test/factories"
import { mcpRequest } from "@/test/mcp"

import { actions as pcp, connecting } from "./pcp"
import { registry } from "./registry"

// "Every admin action is one server action in both places."

vi.mock("@/lib/server/auth", () => ({ getAuth: () => undefined }))

const root = path.join(import.meta.dirname, "..", "..", "..")
const areas = async (dir: string) =>
  (await readdir(path.join(root, dir))).filter(
    (file) =>
      file.endsWith(".ts") &&
      !file.endsWith(".test.ts") &&
      file !== "registry.ts",
  )

const isAction = (value: unknown): value is AnyAction =>
  typeof value === "object" &&
  value !== null &&
  "run" in value &&
  "input" in value &&
  "name" in value

async function definedActions(): Promise<AnyAction[]> {
  const found: AnyAction[] = []
  for (const file of await areas("lib/core/actions")) {
    const loaded: Record<string, unknown> = await import(
      /* @vite-ignore */ path.join(root, "lib/core/actions", file)
    )
    for (const value of Object.values(loaded)) {
      if (isAction(value)) found.push(value)
    }
    found.push(...((loaded.actions as AnyAction[] | undefined) ?? []))
  }
  return [...new Set(found)]
}

/** The action names bound by the exports of lib/actions. */
async function uiBound(): Promise<string[]> {
  const names: string[] = []
  for (const file of await areas("lib/actions")) {
    const loaded: Record<string, unknown> = await import(
      /* @vite-ignore */ path.join(root, "lib/actions", file)
    )
    for (const value of Object.values(loaded)) {
      const name = (value as { actionName?: unknown }).actionName
      if (typeof name === "string") names.push(name)
    }
  }
  return names
}

const names = registry.map((action) => action.name)

describe("the action registry", () => {
  let test: TestDb
  beforeAll(async () => {
    test = await createTestDb()
  })
  afterAll(() => test.close())

  it("has every action that is defined", async () => {
    const missing = (await definedActions()).filter(
      (action) => !registry.includes(action),
    )
    expect(missing.map((action) => action.name)).toEqual([])
  })

  it("names each action once", () => {
    expect(names).toEqual([...new Set(names)])
  })

  it("binds every action in the UI, and nothing else", async () => {
    const bound = await uiBound()
    expect(names.filter((name) => !bound.includes(name))).toEqual([])
    expect(bound.filter((name) => !names.includes(name))).toEqual([])
  })

  it("serves every action as an MCP tool, those about a PCP only with one, but for connecting it", async () => {
    const admin = await makeAdmin(test.db)
    const list = async () => {
      const { tools } = await mcpRequest({ db: test.db, admin }, "tools/list")
      return {
        names: (tools as { name: string }[]).map((tool) => tool.name).sort(),
        tools: tools as { name: string }[],
      }
    }
    const about = pcp
      .filter((action) => !connecting.includes(action))
      .map((action) => action.name)
    const without = names.filter((name) => !about.includes(name)).sort()
    const none = await list()
    expect(none.names).toEqual(without)
    // No other tool names one.
    expect(
      none.tools
        .filter((tool) => /pcp/i.test(JSON.stringify(tool)))
        .map((tool) => tool.name)
        .sort(),
    ).toEqual(["connect_pcp", "discard_pcp_proposal", "get_pcp"])

    const { id: orgId } = await makeOrg(test.db)
    const row = { address: "https://pcp.example", metadata: {}, clientId: "c" }
    await test.db.pcpConnection.create({ data: { orgId, ...row } })
    const now = async (data: { tokensBox?: string | null; lostAt?: Date }) => {
      await test.db.pcpConnection.update({ where: { orgId }, data })
      return (await list()).names
    }
    // Only begun, then connected, then lost.
    expect(await now({})).toEqual(without)
    expect(await now({ tokensBox: "x" })).toEqual([...names].sort())
    expect(await now({ tokensBox: null, lostAt: new Date() })).toEqual(
      [...names].sort(),
    )
  })

  // Destructive means the effect cannot be recovered (docs/mcp.md). Adding a
  // tool here, or leaving one out, is a choice to make on purpose.
  it("marks as destructive only what cannot be got back", () => {
    expect(
      registry
        .map(toolFor)
        .filter((tool) => tool.annotations?.destructiveHint)
        .map((tool) => tool.name)
        .sort(),
    ).toEqual([
      "add_comment",
      "disconnect_fixer_provider",
      "disconnect_pcp",
      "post_comment_again",
      "remove_admin",
      "remove_app",
      "remove_logo",
      "remove_repository",
      "reply_to_watchers",
      "reset_branding",
      "revoke_admin_invite",
      "revoke_admin_token",
      "revoke_api_key",
      "revoke_outage_key",
      "rotate_webhook_secret",
    ])
  })

  it("passes the catalogue checks", () => {
    expect(
      catalogueProblems(registry.map(toolFor), {
        descriptionStarts: USE_THIS_WHEN,
      }),
    ).toEqual([])
  })
})
