import { renderToStaticMarkup } from "react-dom/server"
import { expect, it, vi } from "vitest"

import { AppCheckCard } from "./app-check-card"

let answer: object

vi.mock("@/lib/server/action", () => ({ runQuery: async () => answer }))

const shown = async () => renderToStaticMarkup(await AppCheckCard())

it("shows what the GitHub App lacks, and only then", async () => {
  const page = "https://github.com/settings/apps/kaido/permissions"
  const push = { kind: "event", name: "push", label: "Push", level: null }
  answer = { ok: true, complete: true, missing: [], page }
  expect(await shown()).toBe("")
  answer = { ok: false, message: "GitHub could not be reached." }
  expect(await shown()).toBe("")
  answer = {
    ok: true,
    complete: false,
    missing: [{ ...push, cost: "It is slower." }],
    page,
  }
  const html = await shown()
  expect(html).toContain("Push")
  expect(html).toContain("It is slower.")
  expect(html).toContain(page)
})
