import { describe, expect, it } from "vitest"

import { readAnswer, verdictToolSchema } from "./answer"
import { REVIEWER_BRIEF } from "./prompt"

const answer = (over: Record<string, unknown>) =>
  readAnswer({ kind: "hold", reasoning: "r", issueKind: "bug", ...over })

describe("whether a failing test makes sense", () => {
  it("is asked for", () => {
    expect(REVIEWER_BRIEF).toContain("testable")
    expect(
      verdictToolSchema({ repoIds: [], canSync: false }).properties,
    ).toHaveProperty("testable")
  })

  it.each([
    [{ testable: true }, true],
    [{ testable: false }, false],
    [{}, false],
    [{ testable: "yes" }, false],
    [{ testable: true, issueKind: "feature" }, false],
  ])("reads %j", (over, testable) => {
    const read = answer(over)
    if (!read.ok) throw new Error(read.problem)
    expect(read.answer.triage.testable).toBe(testable)
  })
})
