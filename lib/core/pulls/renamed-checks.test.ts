import { ok } from "@kaperkunde/next-kit"
import { describe, expect, it } from "vitest"

import type { ForgeAdapter } from "@/lib/core/contracts/forge"

import { goneChecks } from "./renamed-checks"

const PATH = ".github/workflows/ci.yml"
const flow = (jobs: object, on: unknown = "pull_request") =>
  JSON.stringify({ on, jobs })
const named = (name: string) => flow({ unit: { name } })

type Files = Record<string, string>
type Case = {
  /** Where the pull request left the base branch, its head, and the base now. */
  from: string | Files
  head: string | Files
  base: string | Files
  start?: string | Files
  absent?: string
  ran?: string[]
  reviewed?: boolean
}

const filesOf = (one: string | Files): Files =>
  typeof one === "string" ? { [PATH]: one } : one

async function gone(at: Case) {
  const read = {
    head: [at.from, at.head],
    main: [at.base, at.base],
    start: [at.start ?? at.from, at.start ?? at.from],
  }
  const forge = {
    readFiles: async (_: string, input: { head: keyof typeof read }) => {
      const [before, after] = read[input.head].map(filesOf)
      const paths = new Set([...Object.keys(before!), ...Object.keys(after!)])
      return ok({
        files: [...paths].map((path) => ({
          path,
          before: before![path] ?? null,
          after: after![path] ?? null,
          complete: true,
        })),
      })
    },
  } as unknown as ForgeAdapter
  const found = await goneChecks(
    { forge, repo: "acme/web" },
    {
      base: "main",
      head: "head",
      absent: [at.absent ?? "old"],
      ran: at.ran ?? ["new"],
      earlier: ["start"],
      reviewed: at.reviewed ?? true,
    },
  )
  return found.ok && found.gone.length > 0
}

const [old, now] = [named("old"), named("new")]
const matrix = (node: string[], more: object = {}) =>
  flow({ old: { strategy: { matrix: { node, ...more } } } })
const calls = { ci: { uses: "./.github/workflows/unit.yml" } }
const called = (name: string) => ({
  [PATH]: flow(calls),
  ".github/workflows/unit.yml": flow({ unit: { name } }, { workflow_call: {} }),
})

describe("a check that no job has the name of any more", () => {
  it.each<[string, Case]>([
    ["renamed on the base branch", { from: old, head: old, base: now }],
    [
      "renamed there, and brought in since",
      { from: now, head: now, base: now, start: old },
    ],
    ["renamed by the pull request", { from: old, head: now, base: old }],
    ["taken out", { from: old, head: old, base: flow({ lint: {} }) }],
    [
      "a value of a matrix",
      {
        from: matrix(["18"]),
        head: matrix(["18"]),
        base: matrix(["20"]),
        absent: "old (18)",
        ran: ["old (20)"],
      },
    ],
    [
      "in a workflow that another one calls",
      {
        from: called("old"),
        head: called("old"),
        base: called("new"),
        absent: "ci / old",
        ran: ["ci / new"],
      },
    ],
    [
      "moved into a workflow that is called",
      {
        from: flow({ old: {} }),
        head: flow({ old: {} }),
        base: called("old"),
        ran: ["ci / old"],
      },
    ],
  ])("is gone: %s", async (_, at) => {
    expect(await gone(at)).toBe(true)
  })

  it.each<[string, Case]>([
    ["still there", { from: old, head: old, base: old }],
    ["added by the pull request", { from: now, head: old, base: now }],
    ["added on the base branch since", { from: now, head: now, base: old }],
    [
      "taken away by a pull request that nobody saw",
      { from: old, head: now, base: old, reviewed: false },
    ],
    [
      "its job did not run under the new name",
      { from: old, head: old, base: now, ran: ["lint"] },
    ],
    [
      "never a job, like one of another service",
      { from: now, head: now, base: now },
    ],
    [
      "a job whose name only a run can tell",
      { from: old, head: old, base: named("${{ inputs.name }}") },
    ],
    [
      "a matrix that only a run can tell",
      {
        from: matrix(["18"]),
        head: matrix(["18"]),
        base: matrix(["20"], { include: [] }),
        absent: "old (18)",
        ran: ["old (20)"],
      },
    ],
    [
      "a workflow of another repository",
      {
        from: called("old"),
        head: called("old"),
        base: flow({ ci: { uses: "acme/ci/.github/workflows/a.yml@v1" } }),
        absent: "ci / old",
        ran: ["ci / new"],
      },
    ],
    ["a workflow that cannot be read", { from: old, head: old, base: "a: [" }],
  ])("is still expected: %s", async (_, at) => {
    expect(await gone(at)).toBe(false)
  })
})
