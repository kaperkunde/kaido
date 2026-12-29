import { describe, expect, it } from "vitest"

import { threeOf } from "@/lib/core/cards/words"
import { OPINION, PULL_RUN } from "@/lib/strings/pulls"

import { changeOf, whyFailed } from "./know"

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

  it("is at most three sentences", () => {
    const text = threeOf("One. Two. Three. Four.", "Five. Six. Seven.")
    expect(text.match(/\./g)!.length).toBeLessThanOrEqual(3)
    expect(text).toContain("One.")
  })
})
