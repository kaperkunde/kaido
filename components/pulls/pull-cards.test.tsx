import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import { PullCards, type PullRow } from "./pull-cards"

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }) }))
// The package imports "next/link" without its extension, which Node refuses.
vi.mock("@kaperkunde/ui/button", () => ({
  Button: ({
    variant,
    ...props
  }: React.ComponentProps<"button"> & { variant?: string }) => (
    <button data-variant={variant} {...props} />
  ),
  buttonVariants: () => "",
}))
// Closed, it draws nothing on the server.
vi.mock("@kaperkunde/ui/menu", () => ({
  Menu: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  MenuContent: ({ children }: React.PropsWithChildren) => <>{children}</>,
  MenuTrigger: (props: React.ComponentProps<"button">) => <button {...props} />,
  MenuItem: (props: React.ComponentProps<"button">) => <button {...props} />,
}))
vi.mock("@/lib/actions/pulls", () => ({
  mergePullAction: vi.fn(),
  cancelPullMergeAction: vi.fn(),
  closePullAction: vi.fn(),
}))

const pull: PullRow = {
  repoId: "r",
  repo: "acme/web",
  number: 1,
  title: "Change",
  url: null,
  author: "sam",
  openedBy: "people",
  draft: false,
  base: "main",
  checks: "passed",
  conflicts: false,
  merged: false,
  closed: false,
  judged: null,
  ready: true,
  notStarted: [],
  waitsFor: null,
  needsYou: true,
  needsPerson: false,
  hold: null,
  protectedChange: null,
  close: null,
  closeOlder: false,
  dropped: false,
  issueNumber: null,
  fixRun: null,
  createdAt: "2026-12-01T00:00:00.000Z",
  head: "a",
  ownBranch: true,
  fixing: true,
  github: true,
  fixer: null,
}
const fixer: NonNullable<PullRow["fixer"]> = {
  runId: "p",
  state: "running",
  merge: false,
  stuck: false,
  asks: false,
  missing: [],
  outcome: null,
  note: null,
  at: "2026-12-01T00:00:00.000Z",
}
const fixRun = { id: "f", number: 28, working: true, merges: false }

const html = (change: Partial<PullRow>) =>
  renderToStaticMarkup(<PullCards pulls={[{ ...pull, ...change }]} merge />)
const buttons = (change: Partial<PullRow>) =>
  [...html(change).matchAll(/>([^<]*)<\/button>/g)].map((match) => match[1])

describe("the button on a pull request", () => {
  it.each<[string, Partial<PullRow>]>([
    ["Merge", {}],
    ["Fix, then merge", { checks: "failed" }],
    ["Fix, then merge", { conflicts: true }],
    ["Merge when green", { checks: "running" }],
    ["Merge when green", { checks: "held" }],
    ["Merge when green", { checks: "unknown" }],
    ["Merge when green", { conflicts: null }],
    ["Merge when green", { notStarted: ["test"] }],
    ["Merge when green", { fixer, checks: "failed" }],
    ["Merge when green", { fixRun, checks: "failed" }],
    ["Merge without checks", { checks: "none" }],
    ["Merge without checks", { checks: "none", conflicts: null }],
  ])("says %s", (label, change) => {
    expect(buttons(change)).toEqual([label])
  })

  it("names the checks that never ran beside it", () => {
    const change = {
      fixer: { ...fixer, state: "stopped" as const, missing: ["e2e"] },
    }
    expect(buttons(change)).toEqual(["Merge without them"])
    expect(html(change)).toContain("Never ran: e2e")
  })

  it.each<[string, Partial<PullRow>]>([
    ["From a fork", { checks: "failed", ownBranch: false }],
    ["Fixing is off for acme/web", { conflicts: true, fixing: false }],
    [
      "On hold: it is a draft",
      { draft: true, ready: false, waitsFor: "On hold: it is a draft" },
    ],
    [
      "Merges by itself",
      {
        fixRun: { ...fixRun, merges: true },
        waitsFor: "Merges by itself once the checks are in",
      },
    ],
  ])("gives way to the reason: %s", (why, change) => {
    expect(buttons(change)).toEqual([])
    expect(html(change)).toContain(why)
    expect(html(change)).not.toContain("alert")
  })

  it("offers to close one that has no use, before it offers to merge", () => {
    const shown = html({ conflicts: true, close: "main has it already." })
    expect(buttons({ conflicts: true, close: "main has it already." })).toEqual(
      ["Close pull request", "Fix, then merge"],
    )
    expect(shown).toContain('data-variant="outline"')
    expect(buttons({ close: "Dropped.", dropped: true })).toEqual([
      "Close pull request",
    ])
  })

  it("offers that beside the merge once somebody pushed", () => {
    const shown = html({ close: "main has it already.", closeOlder: true })
    expect(shown.indexOf("Close pull request")).toBeGreaterThan(0)
    expect(shown).toMatch(/data-variant="outline"[^>]*>Close pull request/)
    expect(shown).toMatch(/data-variant="default"[^>]*>Merge</)
  })

  it("says why one was closed, and asks for nothing", () => {
    const change: Partial<PullRow> = {
      closed: true,
      ready: false,
      checks: "failed",
      fixer: { ...fixer, state: "closed", outcome: "Closed: main has it." },
    }
    expect(html(change)).toContain("Closed: main has it.")
    expect(buttons(change)).toEqual([])
    expect(html(change)).not.toMatch(/>Closed</)
  })

  describe("one that must not be merged yet", () => {
    const hold = "Don't merge this yet: move the data."
    const held: Partial<PullRow> = { ready: false, hold, waitsFor: hold }
    const times = (text: string, part: string) => text.split(part).length - 1

    it("says why, offers to close it, and to merge only in the menu", () => {
      const shown = html(held)
      expect(times(shown, "move the data.")).toBe(1)
      expect(shown).not.toContain("Ready to merge")
      expect(buttons(held)).toEqual([
        "Close pull request",
        "More",
        "Merge anyway",
      ])
    })

    it("says it once where the fixer's run ended for it", () => {
      const outcome = `Not merged. ${hold}`
      const change = {
        ...held,
        close: "main has it.",
        fixer: { ...fixer, state: "stopped" as const, outcome },
      }
      expect(times(html(change), "move the data.")).toBe(1)
      expect(times(html(change), "Close pull request")).toBe(1)
    })

    it("offers no merge that cannot be, and no close under a fix run", () => {
      const fork = { ...held, checks: "failed" as const, ownBranch: false }
      expect(buttons(fork)).toEqual(["Close pull request"])
      const run = { ...held, fixRun, waitsFor: "Waits for the fixer" }
      expect(buttons(run)).toEqual(["More", "Merge anyway"])
      expect(html(run)).toContain("Waits for the fixer")
      expect(html(run)).toContain("move the data.")
    })
  })

  it("takes a merge that waits back", () => {
    expect(html({ fixer: { ...fixer, merge: true } })).toContain("Cancel merge")
    expect(
      html({ fixer: { ...fixer, merge: true, state: "merging" } }),
    ).not.toContain("<button")
  })

  it("says which protected files changed, and takes the press for them", () => {
    const change = {
      protectedChange: "Changes protected files: a.yml. It pins Node 24.",
      fixer: { ...fixer, merge: true, asks: true },
    }
    expect(html(change)).toContain("a.yml. It pins Node 24.")
    expect(buttons(change)).toEqual(["Merge when green", "Cancel merge"])
  })

  it("offers another try with the reason, the rest of it behind More", () => {
    const reason = `No runner is online. ${"Look there. ".repeat(40)}The end.`
    const shown = html({
      fixer: {
        ...fixer,
        merge: true,
        stuck: true,
        state: "blocked",
        outcome: reason,
      },
    })
    expect(shown).toContain("Needs you")
    expect(shown).toContain("Try again")
    expect(shown).toContain("Cancel merge")
    expect(shown.indexOf("More")).toBeLessThan(shown.indexOf("The end."))
  })
})
