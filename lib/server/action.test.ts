import { ok } from "@kaperkunde/next-kit"
import { describe, expect, it, vi } from "vitest"
import { z } from "zod"

import { defineAction } from "@/lib/core/contracts/action"

import { callAction } from "./action"

vi.mock("server-only", () => ({}))
vi.mock("next/cache", () => ({ revalidatePath() {} }))
vi.mock("@/lib/core/runner", () => ({ kickJobs() {} }))
vi.mock("@/lib/db", () => ({ getDb: () => ({}) }))
vi.mock("@/lib/server/request", () => ({ sameOrigin: async () => true }))
vi.mock("./session", () => ({}))
vi.mock("@/lib/server/session", () => ({
  currentAdmin: async () => ({ id: "a", name: "Ada" }),
  currentOrg: async () => ({ id: "o" }),
}))

describe("what a button gets back", () => {
  it("says it worked, though the answer has a status of its own", async () => {
    const action = defineAction({
      name: "decide",
      title: "Decide",
      description: "Use this when testing.",
      kind: "write",
      input: z.object({}),
      output: z.object({ status: z.string() }),
      run: async () => ok({ status: "open" }),
    })
    expect(await callAction(action)({})).toMatchObject({ status: "ok" })
  })
})
