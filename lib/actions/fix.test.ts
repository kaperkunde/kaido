import { expect, it, vi } from "vitest"

import { updateFixSetupAction } from "./fix"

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
