import { ok } from "@kaperkunde/next-kit"
import { describe, expect, it } from "vitest"

import {
  currentFailure,
  earlierFailures,
  FAILURES_MAX,
  failureKey,
  mayRetry,
  readFailures,
  type FailedCheck,
} from "./failures"

const check = (
  error: string | null,
  step: string | null = "ci: pnpm test",
  name = "ci",
): FailedCheck => ({ name, step, error, url: null })
const key = (...checks: FailedCheck[]) => failureKey(checks)

describe("whether two failures are the same", () => {
  it.each([
    [
      "times, durations and places in a file",
      "2026-12-23T10:00:01.123Z src/a.ts:12:5 boom after 312ms",
      "2026-12-23T11:30:44.900Z src/a.ts:14:9 boom after 1.2s",
    ],
    [
      "commits, links and temporary folders",
      "At 1a2b3c4d5e in /tmp/run-1/x see https://ci.example/runs/1",
      "At 9f8e7d6c5b in /tmp/run-2/x see https://ci.example/runs/2",
    ],
    ["colours", "\u001b[31mboom\u001b[0m", "boom"],
  ])("leaves out %s", (_what, one, two) => {
    expect(key(check(one))).toBe(key(check(two)))
  })

  it.each([
    ["another step of the same check", check("exit 1", "ci: pnpm lint")],
    ["another error", check("Expected 3 to be 4")],
    ["another exit code", check("Process completed with exit code 137.")],
    [
      "another check",
      check("Process completed with exit code 1.", undefined, "e2e"),
    ],
  ])("tells %s apart", (_what, other) => {
    expect(key(check("Process completed with exit code 1."))).not.toBe(
      key(other),
    )
  })

  it("does not look at the order, but at every check", () => {
    const [a, b] = [check("a"), check("b", null, "e2e")]
    expect(key(a, b)).toBe(key(b, a))
    expect(key(a, b)).not.toBe(key(a))
  })

  it("looks only at what repeats in a batch, where something does", () => {
    const seen = (of: FailedCheck, repeats: boolean): FailedCheck => ({
      ...of,
      seen: {
        with: { failed: repeats ? 4 : 1, ran: 5 },
        without: { failed: 0, ran: 1 },
        repeats,
        links: [],
      },
    })
    const hang = seen(check("hangs", null, "e2e"), true)
    const chance = seen(check("download broke off", null, "e2e 2"), false)
    expect(key(hang, chance)).toBe(key(hang))
    expect(key(hang, chance)).not.toBe(key(chance))
  })
})

describe("whether the fixer gets another try", () => {
  it("stops at the same failure twice in a row", () => {
    expect(mayRetry(["a"])).toBe(true)
    expect(mayRetry(["a", "b"])).toBe(true)
    expect(mayRetry(["a", "b", "a"])).toBe(true)
    expect(mayRetry(["a", "b", "b"])).toBe(false)
  })

  it("stops at some point however they differ", () => {
    const keys = Array.from({ length: FAILURES_MAX }, (_, index) => `${index}`)
    expect(mayRetry(keys.slice(1))).toBe(true)
    expect(mayRetry(keys)).toBe(false)
  })
})

describe("what the forge says of a failure", () => {
  it("is cleaned, cut and without secrets", async () => {
    const asked: unknown[] = []
    const found = await readFailures(
      {
        describeFailure: async (...args) => {
          asked.push(args)
          return ok({
            step: "ci: pnpm\u202e lint",
            output: `The start\n${"x".repeat(5000)}\npassword=hunter22${"\nmore".repeat(20)}`,
          })
        },
      },
      "acme/web",
      [
        {
          name: "ci",
          state: "failed",
          url: "https://ci.example/1",
          suiteId: "s",
        },
        { name: "legacy", state: "failed", url: null },
      ],
    )
    expect(asked).toEqual([["acme/web", "s", "ci"]])
    expect(found[0]).toMatchObject({
      name: "ci",
      step: "ci: pnpm lint",
      url: "https://ci.example/1",
    })
    expect(found[0]!.error).toMatch(/^The start\n/)
    expect(found[0]!.error).not.toContain("hunter22")
    expect(found[0]!.error!.length).toBeLessThan(300)
    expect(found[1]).toEqual(check(null, null, "legacy"))
  })

  it("is never cut in the middle of an emoji", async () => {
    const at = (max: number) => `${"x".repeat(max - 1)}\u{1F600}`
    const [found] = await readFailures(
      {
        describeFailure: async () => ok({ step: at(200), output: at(200) }),
      },
      "acme/web",
      [{ name: at(100), state: "failed", url: null, suiteId: "s" }],
    )
    expect(found).toEqual(
      check("x".repeat(199), "x".repeat(199), "x".repeat(99)),
    )
  })
})

describe("what the fixer is told", () => {
  it("quotes what failed now", () => {
    expect(currentFailure({ checks: [check("boom")] })).toMatch(
      /^<untrusted-\w+ source="failed checks">\nci · step: ci: pnpm test\nboom\n<\/untrusted-/,
    )
  })

  it("quotes every earlier failure, and what was tried", () => {
    const text = earlierFailures([
      { checks: [check("one")], tried: "Renamed\nit" },
      { checks: [check("two")], tried: "Merged", solved: true },
    ])!
    expect(text).toMatch(/^<untrusted-\w+ source="earlier failures">/)
    expect(text).toMatch(/Failure 1\n[^]*one\nTried: Renamed it\n\nFailure 2\n/)
    expect(text).toMatch(/Tried: Merged\nThat solved it\.\n/)
    expect(earlierFailures([])).toBeNull()
  })

  it("keeps the newest where they do not all fit", () => {
    const text = earlierFailures(
      Array.from({ length: 5 }, (_, index) => ({
        checks: [check(`${index} ${"x".repeat(2000)}`)],
      })),
    )!
    expect(text).toContain("Failure 5")
    expect(text).not.toContain("Failure 1\n")
    expect(text.length).toBeLessThan(6200)
  })
})
