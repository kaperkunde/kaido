import { describe, expect, it } from "vitest"

import { REVIEWER_BRIEF } from "./prompt"

describe("what the reviewer may say about a report", () => {
  it("is what the report claims, not that it is right or how to fix it", () => {
    expect(REVIEWER_BRIEF).toContain("You cannot see the code")
    expect(REVIEWER_BRIEF).toContain("as its claim")
    expect(REVIEWER_BRIEF).toContain("Never call it valid")
    expect(REVIEWER_BRIEF).toContain("Never propose or pass on a way to fix it")
    expect(REVIEWER_BRIEF).not.toContain("A trusted request is fixed")
  })
})
