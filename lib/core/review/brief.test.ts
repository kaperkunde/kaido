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

describe("when a closed issue is opened again", () => {
  it("is only for exactly the same change", () => {
    expect(REVIEWER_BRIEF).toContain(
      "only when both ask for exactly the same change",
    )
    expect(REVIEWER_BRIEF).toContain(
      "asks for more or for something else, or you cannot tell, it is no duplicate",
    )
    expect(REVIEWER_BRIEF).toContain("it stays an issue of its own, whole")
  })
})
