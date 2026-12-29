import { describe, expect, it } from "vitest"

import { threeOf } from "@/lib/core/cards/words"
import { OPINION, PULL_ASK, PULL_RUN } from "@/lib/strings/pulls"

import { changeOf, toKnow, whyFailed, withoutRepeats } from "./know"

const said = (summary: string) =>
  ({ summary }) as NonNullable<Parameters<typeof changeOf>[0]["said"]>

describe("what there is to know about a pull request", () => {
  it("says what changes: the fixer's words, the model's, then the issue's", () => {
    const from = { own: "Exports work.", said: said("B."), issue: "C." }
    expect(changeOf(from).change).toBe("Exports work.")
    expect(changeOf({ ...from, own: null }).change).toBe("B.")
    expect(changeOf({ ...from, own: null, said: null }).change).toBe("C.")
  })

  it("keeps the mark of what could not be checked apart from the change", () => {
    expect(
      changeOf({
        own: null,
        said: said(`${OPINION.unchecked} It pins Node.`),
        issue: null,
      }),
    ).toEqual({ change: "It pins Node.", unchecked: true })
  })

  it("says why a fix failed", () => {
    const run = {
      state: "failed" as const,
      blockedOn: null,
      outcome: "The session broke off.",
      note: "The key is missing.",
    }
    expect(whyFailed(run, false)).toBe("The session broke off.")
    expect(whyFailed({ ...run, outcome: PULL_RUN.nothing }, false)).toBe(
      "The key is missing.",
    )
    expect(whyFailed({ ...run, state: "passed" }, false)).toBeNull()
  })

  it.each([
    ["All checks passed.", true],
    ["It is small, and its checks have passed.", true],
    ["CI is green; nothing else changed.", true],
    ["It merges once its checks have passed.", false],
    ["The checks have not passed.", false],
    ["It pins Node.", false],
  ])("knows whether this says that the checks passed: %s", (text, says) => {
    expect(withoutRepeats([PULL_ASK.passed], [text], [])).toHaveLength(
      says ? 0 : 1,
    )
  })

  it("names the failing checks once", () => {
    const failing = ["build", "test"]
    const line = OPINION.failing(failing)
    const why = PULL_RUN.sameTwice("build, test (exit code 1)")
    expect(withoutRepeats([why, line], [], failing)).toEqual([why])
    // One of them is new, or only sounds like it.
    expect(
      withoutRepeats([PULL_RUN.sameTwice("build"), line], [], failing),
    ).toHaveLength(2)
    expect(
      withoutRepeats(["The latest build failed.", line], [], failing),
    ).toHaveLength(2)

    const pull = {
      checks: "failed",
      failed: failing,
      review: null,
      conflicts: false,
      base: "main",
    } as unknown as Parameters<typeof toKnow>[0]["pull"]
    const known = (failed: string) =>
      toKnow({ pull, failed, close: null, opinion: null, unchecked: false })
    expect(known(PULL_RUN.stillRed)).toEqual([line])
    expect(known("The key is missing.")).toEqual(["The key is missing.", line])
  })

  it("is at most three sentences", () => {
    const text = threeOf("One. Two. Three. Four.", "Five. Six. Seven.")
    expect(text.match(/\./g)!.length).toBeLessThanOrEqual(3)
    expect(text).toContain("One.")
  })
})
