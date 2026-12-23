import { describe, expect, it } from "vitest"

import { untried, usualChecks, withFailure, withTry } from "./failures"

const check = (error: string, name = "test") => [
  { name, url: null, step: null, error },
]

describe("the checks that normally run", () => {
  it.each([
    ["its own come first", ["a"], [["b"]], ["a"]],
    ["on most of the others", null, [["a", "b"], ["a"], ["a", "c"]], ["a"]],
    ["those without any do not count", null, [[], [], ["a"]], ["a"]],
    ["none anywhere", null, [[], []], []],
    ["nothing to go by", null, [], null],
  ])("%s", (_, own, merged, usual) => {
    expect(usualChecks({ own, merged })).toEqual(usual)
  })
})

describe("what failed so far", () => {
  it("does not count what was so before the fixer began", () => {
    let run: { failures: object[] } = { failures: [] }
    const next = (error: string) => {
      const result = withFailure(run, "code", check(error))
      run = { failures: result.failures }
      return result
    }
    expect(next("a").goOn).toBe(true)
    // Read again before anything was tried.
    expect(next("a").failures).toHaveLength(1)
    run = { failures: withTry(run, { files: ["a.ts"], said: "Did it." }) }
    expect(untried(run)).toBeNull()
    expect(run.failures[0]).toMatchObject({
      tried: "Changed a.ts. Reported: Did it.",
    })
    expect(next("a").goOn).toBe(true)
    run = { failures: withTry(run, { files: [], said: null }) }
    expect(next("a").goOn).toBe(false)
  })

  it("reads a row it does not know as none", () => {
    expect(untried({ failures: [{ kind: "else" }] })).toBeNull()
  })
})
