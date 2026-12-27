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
  requestPullOpinionAction: vi.fn(),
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
  opinion: null,
  toFix: null,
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

const advises = (
  verdict: NonNullable<PullRow["opinion"]>["verdict"],
  extra: Partial<NonNullable<PullRow["opinion"]>> = {},
): PullRow["opinion"] => ({
  state: "made",
  verdict,
  summary: "It updates the date picker.",
  byRule: false,
  ...extra,
})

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
    const why = "main has it already."
    const change = {
      conflicts: true,
      close: why,
      opinion: advises("close", { summary: why, byRule: true }),
    }
    expect(buttons(change)).toEqual([
      "Close pull request",
      "More",
      "Fix, then merge",
    ])
    expect(buttons({ ...change, dropped: true })).toEqual([
      "Close pull request",
    ])
  })

  it("offers that beside the merge once somebody pushed", () => {
    expect(
      buttons({ close: "main has it already.", closeOlder: true }),
    ).toEqual(["Merge", "More", "Close pull request"])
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

  describe("what is next", () => {
    const order = (change: Partial<PullRow>, parts: string[]) => {
      const shown = html(change)
      const at = parts.map((part) => shown.indexOf(part))
      expect(at).not.toContain(-1)
      expect(at).toEqual(at.toSorted((a, b) => a - b))
    }

    it("comes first, then why, the button, and the background last", () => {
      order(
        {
          opinion: advises("merge"),
          issueNumber: 7,
          fixer: { ...fixer, state: "passed", outcome: "Checks are green." },
        },
        [
          "Kaido recommends",
          "Merge it",
          "It updates the date picker.",
          ">Merge</button>",
          "Checks passed",
          "Background",
          "Checks are green.",
          "Issue #7",
        ],
      )
    })

    it("is nothing while others are at it, whatever is recommended", () => {
      const change: Partial<PullRow> = {
        opinion: advises("merge"),
        checks: "running",
        ready: false,
        needsYou: false,
        waitsFor: "Waits for build",
      }
      order(change, ["Nothing for you to do now", "Waits for build", "Merge"])
      expect(html(change)).not.toContain("Merge it")
    })

    it("is what is in the way, not the merge, where something is", () => {
      const change: Partial<PullRow> = {
        opinion: advises("merge"),
        ready: false,
        waitsFor: "Waits for a review",
      }
      order(change, ["Needs you", "Waits for a review", "Kaido recommends"])
      expect(html(change)).not.toContain("Merge it")
    })

    it("is to put right what stopped the fixer, with the reason", () => {
      order(
        {
          ready: false,
          waitsFor: "Waits for you",
          checks: "failed",
          opinion: advises("fix", { summary: "These checks fail: e2e." }),
          fixer: {
            ...fixer,
            merge: true,
            stuck: true,
            state: "blocked",
            outcome: "The key expired.",
          },
        },
        [
          "Put this right",
          "The key expired.",
          ">Try again</button>",
          "Background",
        ],
      )
    })

    it("leads to the fix run that asks, once", () => {
      const change: Partial<PullRow> = {
        fixRun,
        ready: false,
        waitsFor: "Waits for you: fix run #28 needs an answer",
      }
      order(change, ["Waits for you", "Answer in fix run #28", "</button>"])
      expect(html(change)).not.toContain(">Fix run #28<")
    })
  })

  describe("one that must not be merged yet", () => {
    const hold = "Don't merge this yet: move the data."
    const held: Partial<PullRow> = { ready: false, hold, waitsFor: hold }
    const times = (text: string, part: string) => text.split(part).length - 1

    it("says why, and offers to merge or to close it only in the menu", () => {
      const shown = html(held)
      expect(times(shown, "move the data.")).toBe(1)
      expect(shown).not.toContain("Ready to merge")
      expect(buttons(held)).toEqual([
        "More",
        "Merge anyway",
        "Close pull request",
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
      expect(buttons(fork)).toEqual(["More", "Close pull request"])
      const run = { ...held, fixRun, waitsFor: "Waits for the fixer" }
      expect(buttons(run)).toEqual(["More", "Merge anyway"])
      expect(html(run)).toContain("Waits for the fixer")
      expect(html(run)).toContain("move the data.")
    })
  })

  describe("with what Kaido recommends", () => {
    const close = "Close pull request"
    const waits = { summary: null }

    it.each<[string, Partial<PullRow>, string[]]>([
      ["merge", { opinion: advises("merge") }, ["Merge", "More", close]],
      [
        "fix",
        { opinion: advises("fix"), toFix: "Put it right." },
        ["Fix, then merge", "More", "Merge", close],
      ],
      ["close", { opinion: advises("close") }, [close, "More", "Merge anyway"]],
      ["step", { opinion: advises("step") }, ["More", "Merge anyway", close]],
      [
        "step, with the fixer's reason",
        { opinion: advises("step", { byRule: true }), hold: "Move the data." },
        ["More", "Merge anyway", close],
      ],
      [
        "nothing for now",
        { opinion: advises(null, { state: "looking", ...waits }) },
        ["More", "Merge", close],
      ],
      [
        "nothing while its usage is out",
        { opinion: advises(null, { state: "paused", ...waits }) },
        ["More", "Merge", close],
      ],
      [
        "nothing, as it failed",
        { opinion: advises(null, { state: "failed", ...waits }) },
        ["Merge", "More", close],
      ],
    ])("has %s as the button, and the others in the menu", (_, change, all) => {
      expect(buttons(change).filter((name) => name !== "Look again")).toEqual(
        all,
      )
    })

    it("asks for a new one only where the model made it, or could not", () => {
      const asks = (opinion: PullRow["opinion"]) =>
        buttons({ opinion }).includes("Look again")
      expect(asks(advises("merge"))).toBe(true)
      expect(asks(advises(null, { state: "failed" }))).toBe(true)
      expect(asks(advises(null, { state: "looking" }))).toBe(false)
      expect(asks(advises("merge", { byRule: true }))).toBe(false)
    })

    it("cannot have a fork put right, and says so", () => {
      const change = {
        opinion: advises("fix"),
        toFix: "Put it right.",
        ownBranch: false,
      }
      expect(html(change)).toContain("From a fork")
      expect(buttons(change)).not.toContain("Fix, then merge")
    })

    it("shows the summary as text, right under the title", () => {
      const shown = html({
        opinion: advises("merge", { summary: "<a href='x'>Safe</a>" }),
      })
      expect(shown).toContain("&lt;a href=")
      expect(shown.indexOf("&lt;a")).toBeLessThan(shown.indexOf("Checks"))
    })

    it("says each state in words", () => {
      const said = (state: "looking" | "paused" | "failed") =>
        html({ opinion: advises(null, { state, ...waits }) })
      expect(said("looking")).toContain("Being looked at")
      expect(said("paused")).toContain("out of usage")
      expect(said("failed")).toContain("could not form an opinion")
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
