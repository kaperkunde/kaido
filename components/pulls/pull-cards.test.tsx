import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import { cutShort } from "@/lib/core/fix/cut"
import { pullAsk } from "@/lib/core/pulls/ask"
import { BLOCK, CLOSE, IN_MAIN } from "@/lib/strings/pulls"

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
vi.mock("@/lib/actions/fix", () => ({
  goOnWithoutPermissionAction: vi.fn(),
  stopFixRunAction: vi.fn(),
}))
vi.mock("@/lib/actions/forge", () => ({
  checkWorkflowPermissionAction: vi.fn(),
}))
vi.mock("@/lib/actions/pulls", () => ({
  stopPullRunAction: vi.fn(),
  takeOutOfBatchAction: vi.fn(),
  stopBatchAction: vi.fn(),
  mergePullAction: vi.fn(),
  cancelPullMergeAction: vi.fn(),
  closePullAction: vi.fn(),
  requestPullOpinionAction: vi.fn(),
}))

const pull: PullRow = {
  ask: null,
  block: null,
  batch: null,
  onGithub: false,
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
  inMain: null,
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
  permission: null,
  sessionUrl: null,
  at: "2026-12-01T00:00:00.000Z",
}
const fixRun = {
  id: "f",
  number: 28,
  working: true,
  merges: false,
  sessionUrl: null,
}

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
    ["Merge when checks pass", { checks: "running" }],
    ["Merge when checks pass", { checks: "held" }],
    ["Merge when checks pass", { checks: "unknown" }],
    ["Merge when checks pass", { conflicts: null }],
    ["Merge when checks pass", { notStarted: ["test"] }],
    ["Merge when checks pass", { fixer, checks: "failed" }],
    ["Merge when checks pass", { fixRun, checks: "failed" }],
    ["Merge without checks", { checks: "none" }],
    ["Merge without checks", { checks: "none", conflicts: null }],
  ])("says %s", (label, change) => {
    expect(buttons(change)).toEqual([label])
  })

  it("offers to close one that main has already, and says so", () => {
    const inMain = IN_MAIN.note("main", "production")
    expect(buttons({ inMain })).toEqual(["Merge", CLOSE.button])
    expect(html({ inMain })).toContain(inMain)
  })

  it("takes one out of its batch, or stops that", () => {
    const batch = {
      id: "b",
      state: "testing" as const,
      members: [1, 2],
      says: "Being tested together with #2. Then it merges",
    }
    const change = {
      batch,
      ready: false,
      needsYou: false,
      waitsFor: batch.says,
      fixer: { ...fixer, state: "checking" as const, merge: true },
    }
    expect(buttons(change)).toEqual(["Take out of the batch", "Stop the batch"])
    expect(html(change)).toContain("Being tested together with #2")
    expect(
      buttons({ ...change, batch: { ...batch, id: null, state: "waiting" } }),
    ).toEqual(["Take out of the batch"])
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
    expect(buttons(change)).toEqual(["Close pull request", "Fix, then merge"])
    expect(buttons({ ...change, dropped: true })).toEqual([
      "Close pull request",
    ])
  })

  it("offers that beside the merge once somebody pushed", () => {
    expect(
      buttons({ close: "main has it already.", closeOlder: true }),
    ).toEqual(["Merge", "Close pull request"])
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

    /** As the list puts it together (lib/core/pulls/list.ts). */
    const asked = (
      change: Partial<PullRow>,
      form: unknown = null,
    ): Partial<PullRow> => {
      const row = { ...pull, ...change }
      return {
        ...change,
        ask: pullAsk({
          ...row,
          form,
          red: row.checks === "failed" || row.conflicts === true,
          green: row.checks === "passed" && row.conflicts === false,
          toFix: row.toFix !== null,
          fixable: row.ownBranch && row.fixing,
          stuck: row.fixer?.stuck ?? false,
          fixerAsks: row.fixRun?.working ?? false,
        }),
      }
    }

    it("comes first, then why, the button, and the background last", () => {
      order(
        asked({
          opinion: advises("merge"),
          issueNumber: 7,
          fixer: { ...fixer, state: "passed", outcome: "Checks are green." },
        }),
        [
          "It updates the date picker.",
          "May this be merged?",
          ">Merge</button>",
          "Checks passed",
          "Kaido recommends",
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
    })

    it("is to put right what stopped the fixer, with the reason", () => {
      order(
        asked({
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
        }),
        [
          "Can you put right",
          "The key expired.",
          ">Try again</button>",
          "Background",
        ],
      )
    })

    const main = (change: Partial<PullRow>) =>
      [
        ...html(change).matchAll(
          /<button(?![^>]*data-variant)[^>]*>([^<]*)<\/button>/g,
        ),
      ].map((match) => match[1])

    it.each<[string, string[], Partial<PullRow>]>([
      ["merged", ["Merge"], {}],
      ["put right", ["Fix, then merge"], { checks: "failed" }],
      [
        "put right, by the opinion",
        ["Fix, then merge"],
        { opinion: advises("fix"), toFix: "Put it right." },
      ],
      ["closed", ["Close pull request"], { opinion: advises("close") }],
      ["seen to first", [], { opinion: advises("step") }],
      ["seen to, as a fork is red", [], { checks: "failed", ownBranch: false }],
      ["answered", [], { fixRun }],
      [
        "answered, with a merge asked for",
        [],
        {
          fixRun,
          fixer: { ...fixer, state: "checking", merge: true, asks: true },
        },
      ],
    ])("has the answer as the main button: %s", (_, labels, change) => {
      expect(main(asked(change))).toEqual(labels)
      const form = {
        question: "All good, merge it?",
        recommended: { action: "merge" },
      }
      const shown = asked(change, form)
      expect(main(shown)).toEqual(
        shown.ask?.question === form.question
          ? [expect.stringMatching(/^Merge/)]
          : labels,
      )
    })

    it("is the step that is due, not a merge, whatever the session says", () => {
      const change = asked(
        { checks: "failed", ready: false, hold: "Move the data first." },
        { question: "May I fix it?", recommended: { action: "fix" } },
      )
      expect(main(change)).toEqual([])
      expect(buttons(change)).toEqual(["Merge anyway", "Close pull request"])
      expect(html(change)).toContain("Can you see to what has to happen")
    })

    it("gives the reason to close once, also where the fixer judged so", () => {
      const why = "Nothing uses it."
      const hold = `Kaido recommends to close this. ${why}`
      const shown = html(
        asked({
          opinion: advises("close", { summary: why }),
          hold,
          waitsFor: hold,
          ready: false,
          judged: { verdict: "close", reason: why },
        }),
      )
      expect(shown.split(why)).toHaveLength(2)
    })

    it("says beside the question that there is no opinion", () => {
      const shown = html(
        asked({ opinion: advises(null, { state: "failed", summary: null }) }),
      )
      expect(shown.split("<details")[0]).toContain("could not form an opinion")
      expect(shown).not.toContain("<details")
    })

    it("does not say the title twice", () => {
      expect(html(asked({ title: "Pin it" })).split("Pin it")).toHaveLength(2)
    })

    it("leads to the fix run that asks, once", () => {
      const change = asked({
        fixRun,
        ready: false,
        waitsFor: "Waits for you: fix run #28 needs an answer",
      })
      order(change, [
        "Can you answer it?",
        "Waits for you",
        "Answer in fix run #28",
        "</button>",
      ])
      expect(html(change)).not.toContain(">Fix run #28<")
    })
  })

  describe("one that must not be merged yet", () => {
    const hold = "Don't merge this yet: move the data."
    const held: Partial<PullRow> = { ready: false, hold, waitsFor: hold }
    const times = (text: string, part: string) => text.split(part).length - 1

    it("says why, and makes neither merging nor closing the main button", () => {
      const shown = html(held)
      expect(times(shown, "move the data.")).toBe(1)
      expect(shown).not.toContain("Ready to merge")
      expect(buttons(held)).toEqual(["Merge anyway", "Close pull request"])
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
      expect(buttons(run)).toEqual(["Merge anyway"])
      expect(html(run)).toContain("Waits for the fixer")
      expect(html(run)).toContain("move the data.")
    })
  })

  describe("with what Kaido recommends", () => {
    const close = "Close pull request"
    const waits = { summary: null }

    it.each<[string, Partial<PullRow>, string[]]>([
      ["merge", { opinion: advises("merge") }, ["Merge", close]],
      [
        "fix",
        { opinion: advises("fix"), toFix: "Put it right." },
        ["Fix, then merge", "Merge", close],
      ],
      ["close", { opinion: advises("close") }, [close, "Merge anyway"]],
      ["step", { opinion: advises("step") }, ["Merge anyway", close]],
      [
        "step, with the fixer's reason",
        { opinion: advises("step", { byRule: true }), hold: "Move the data." },
        ["Merge anyway", close],
      ],
      [
        "nothing for now",
        { opinion: advises(null, { state: "looking", ...waits }) },
        ["Merge", close],
      ],
      [
        "nothing while its usage is out",
        { opinion: advises(null, { state: "paused", ...waits }) },
        ["Merge", close],
      ],
      [
        "nothing, as it failed",
        { opinion: advises(null, { state: "failed", ...waits }) },
        ["Merge", close],
      ],
    ])("has %s as the button, and the others beside it", (_, change, all) => {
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

    it("says a summary once that the form has cut", () => {
      const summary = `${"It is out of use. ".repeat(24)}The end.`
      const ask = {
        summary: cutShort(summary, 400),
        question: "May this be closed?",
        recommended: { action: "close_pull_request" as const },
        options: [],
      }
      const shown = html({
        needsYou: true,
        ask,
        opinion: advises("close", { summary }),
      })
      expect(shown.match(/>More</g)).toHaveLength(1)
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

  it("asks about a permission in place of all else, as plain text", () => {
    const change: Partial<PullRow> = {
      ready: false,
      waitsFor: "Waits for you: the fixer needs an answer",
      fixer: {
        ...fixer,
        merge: true,
        state: "blocked",
        outcome: "The session asks for a permission.",
        permission: { wants: "rm -f <b>x</b>", why: "It deletes a file." },
        sessionUrl: "https://fixer.example/s",
      },
    }
    const shown = html(change)
    expect(buttons(change)).toEqual([
      "Go on without it (recommended)",
      "Stop the fix",
    ])
    expect(shown).toContain("rm -f &lt;b&gt;x&lt;/b&gt;")
    expect(shown).toContain("It deletes a file.")
    expect(shown).toContain('href="https://fixer.example/s"')
  })

  it("links to the session of the fix run, and to the fixer's own", () => {
    const wrote = "https://fixer.example/wrote"
    const greens = "https://fixer.example/greens"
    const shown = html({
      issueNumber: 7,
      fixRun: { ...fixRun, working: false, sessionUrl: wrote },
      fixer: { ...fixer, state: "stopped", sessionUrl: greens },
    })
    expect(shown).toContain(`href="${wrote}"`)
    expect(shown).toContain(`href="${greens}"`)
    // Also where the run's own link stands above, as what to answer.
    expect(html({ fixRun: { ...fixRun, sessionUrl: wrote } })).toContain(
      `href="${wrote}"`,
    )
    expect(html({ fixRun, fixer })).not.toContain("Open Claude session")
    expect(
      html({ fixRun: { ...fixRun, sessionUrl: "javascript:alert(1)" } }),
    ).not.toContain("Open Claude session")
  })

  it("takes a merge that waits back", () => {
    expect(html({ fixer: { ...fixer, merge: true } })).toContain("Cancel merge")
    expect(
      html({ fixer: { ...fixer, merge: true, state: "merging" } }),
    ).not.toContain("<button")
  })

  it("says which protected files changed, and takes the press for them", () => {
    const change = {
      protectedChange: "Changes a.yml (protected): it pins Node 24.",
      fixer: { ...fixer, merge: true, asks: true },
    }
    expect(html(change)).toContain("a.yml (protected): it pins Node 24.")
    expect(buttons(change)).toEqual(["Merge when checks pass", "Cancel merge"])
  })

  describe("what only a person can do", () => {
    const pullUrl = "https://github.com/acme/web/pull/1"
    const app = "https://github.com/settings/apps/kaido/permissions"
    const account = "https://github.com/settings/installations/9"
    const block: NonNullable<PullRow["block"]> = {
      code: "permission",
      title: BLOCK.permission.title,
      why: BLOCK.permission.why([".github/workflows/ci.yml"]),
      said: null,
      steps: [
        { text: BLOCK.permission.set, url: app },
        { text: BLOCK.permission.accept, url: account },
      ],
      then: BLOCK.permission.then,
      pullUrl,
    }
    const stuck: NonNullable<PullRow["fixer"]> = {
      ...fixer,
      state: "checking",
      merge: true,
      stuck: true,
      outcome: "Kaido needs one more permission on GitHub to merge this.",
    }
    const links = (change: Partial<PullRow>) =>
      [...html(change).matchAll(/href="(https:[^"]*)"[^>]*>([^<]*)<\/a>/g)].map(
        ([, url, label]) => [label, url],
      )

    it("gives the steps for a permission, and no other try", () => {
      const change = { block, fixer: stuck, waitsFor: "Waits for you" }
      expect(links(change)).toEqual([
        ["Open the account&#x27;s page", account],
        ["Open App settings", app],
        ["Merge on GitHub", pullUrl],
      ])
      expect(buttons(change)).toEqual(["Check again", "Cancel merge"])
      expect(html(change)).toContain("(ci.yml)")
      expect(html(change)).not.toContain(stuck.outcome)
      expect(html(change)).not.toContain("checks pass")
    })

    it("stands in place of a Merge button that would fail", () => {
      expect(buttons({ block })).toEqual(["Check again"])
    })

    it("leads to GitHub where the switch is off, and to the switch", () => {
      const change: Partial<PullRow> = {
        onGithub: true,
        block: {
          ...block,
          ...BLOCK.switchedOff,
          code: "switched_off",
          why: "It changes ci.yml.",
          steps: [{ text: BLOCK.switchedOff.change, url: null }],
          then: null,
        },
      }
      expect(links(change)).toEqual([["Merge on GitHub", pullUrl]])
      expect(buttons(change)).toEqual([])
      expect(html(change)).toContain("/repositories?setup=r#mergeWorkflows-r")
    })

    it("shows GitHub's own reason as plain text, with another try", () => {
      const change: Partial<PullRow> = {
        fixer: stuck,
        block: {
          ...block,
          ...BLOCK.unknown,
          code: "unknown",
          said: "<b>No</b>",
          steps: [],
        },
      }
      expect(html(change)).toContain("&lt;b&gt;No&lt;/b&gt;")
      expect(buttons(change)).toEqual(["Try again", "Cancel merge"])
    })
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
    // Once, and cut by its height: all of it is there for a press to open.
    expect(shown).toMatch(/line-clamp-4[^>]*>No runner is online/)
    expect(shown).toMatch(/<button[^>]*aria-expanded="false"[^>]*>More</)
    expect(shown.match(/No runner is online/g)).toHaveLength(1)
  })
})
