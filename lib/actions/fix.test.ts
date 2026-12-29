import { expect, it, vi } from "vitest"

import {
  allowFixerProviderAction,
  connectFixerProviderAction,
  updateFixSetupAction,
} from "./fix"

const from = vi.hoisted(() => ({ same: true, admin: true }))
const core = vi.hoisted(() => ({
  connectFixer: vi.fn(async () => ({ ok: true, id: "p", name: "P" })),
  updateFixer: vi.fn(async () => ({ ok: true, provider: "p" })),
}))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("@/lib/db", () => ({ getDb: () => "db" }))
vi.mock("@/lib/core/runner", () => ({ kickJobs: vi.fn() }))
vi.mock("@/lib/core/fix/providers", async (original) => ({
  ...(await original<object>()),
  ...core,
}))
vi.mock("@/lib/server/request", () => ({ sameOrigin: async () => from.same }))
vi.mock("@/lib/server/session", () => ({
  currentAdmin: async () => (from.admin ? { id: "a" } : null),
}))

vi.mock("@/lib/server/action", () => ({
  formAction: (_action: unknown, map: (form: FormData) => unknown) => map,
  callAction: () => vi.fn(),
}))

const read = updateFixSetupAction as unknown as (
  form: FormData,
) => Record<string, unknown>

const sent = (fields: Record<string, string>) => {
  const form = new FormData()
  for (const [name, value] of Object.entries(fields)) form.set(name, value)
  return read(form)
}

it("leaves out what the form did not show", () => {
  expect(sent({ strategy: "pr" })).toMatchObject({
    requiredChecks: undefined,
    rulesChooseDelivery: false,
  })
  expect(sent({ strategy: "branch_only" })).toMatchObject({
    rulesChooseDelivery: undefined,
  })
  // Shown and emptied: cleared.
  expect(sent({ strategy: "merge_dev", requiredChecks: "" })).toMatchObject({
    requiredChecks: [],
  })
})

it("gives a provider more only for an admin on Kaido's own pages", async () => {
  const connect = () =>
    connectFixerProviderAction({ url: " https://a.example/mcp ", token: " t " })
  const allow = () =>
    allowFixerProviderAction({ provider: "p", allow: "privateRepos" })
  for (const [same, admin] of [
    [false, true],
    [true, false],
  ] as const) {
    Object.assign(from, { same, admin })
    expect(await connect()).toMatchObject({ status: "error" })
    expect(await allow()).toMatchObject({ status: "error" })
  }
  expect(core.connectFixer).not.toHaveBeenCalled()
  expect(core.updateFixer).not.toHaveBeenCalled()

  Object.assign(from, { same: true, admin: true })
  expect(await connect()).toMatchObject({ status: "ok", id: "p" })
  expect(core.connectFixer).toHaveBeenCalledWith(
    "db",
    { url: "https://a.example/mcp", token: "t" },
    expect.any(Date),
  )
  expect(await allow()).toMatchObject({ status: "ok" })
  expect(core.updateFixer).toHaveBeenCalledWith("db", "p", {
    privateRepos: true,
  })
})
