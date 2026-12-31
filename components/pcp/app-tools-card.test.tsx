import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { getPcp } from "@/lib/core/actions/pcp"
import { PCP } from "@/lib/strings/pcp"

import { AppToolsCard } from "./app-tools-card"

let state: "none" | "connected" | "lost"
let waiting: { proposal: string }[]

vi.mock("@/lib/server/action", () => ({
  runQuery: async (action: unknown) =>
    action === getPcp
      ? { ok: true, state }
      : { ok: true, enabled: true, allowedTools: ["docs/find"], waiting },
}))
vi.mock("./app-tools", () => ({
  AppTools: ({ allowedTools }: { allowedTools: string[] }) => allowedTools,
}))

const shown = async () =>
  renderToStaticMarkup(await AppToolsCard({ app: "shop" }))

describe("the tools of a PCP on an app's Fix setup", () => {
  beforeEach(() => {
    state = "none"
    waiting = []
  })

  it("are absent without one", async () => {
    expect(await shown()).toBe("")
  })

  it("are there with one", async () => {
    state = "connected"
    expect(await shown()).toContain("docs/find")
  })

  it("lead to what was asked for", async () => {
    state = "connected"
    expect(await shown()).not.toContain(PCP.give.waits)
    waiting = [{ proposal: "p1" }]
    expect(await shown()).toContain("/settings/pcp/tools/p1")
  })

  it("say that the connection is lost", async () => {
    state = "lost"
    const html = await shown()
    expect(html).toContain(PCP.appLost)
    expect(html).not.toContain("docs/find")
  })
})
