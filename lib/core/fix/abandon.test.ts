import { describe, expect, it } from "vitest"

import { ABANDON_RULES, readAbandon } from "./abandon"

describe("reading how a session abandons a fix", () => {
  it.each(["already_fixed", "not_a_bug", "needs_person"] as const)(
    "takes %s with its explanation",
    (reason) => {
      expect(
        readAbandon(
          `KAIDO-ABANDON: ${reason}\nThe export already handles this.\nSee the test.`,
        ),
      ).toEqual({
        reason,
        note: "The export already handles this. See the test.",
      })
    },
  )

  it.each([
    ["nothing", undefined],
    ["ordinary words", "I could not fix this."],
    ["a reason that is not on the list", "KAIDO-ABANDON: spam\nBad."],
    ["no explanation", "KAIDO-ABANDON: already_fixed\n  "],
    ["words before it", "Done.\nKAIDO-ABANDON: already_fixed\nWhy."],
    ["a quote of the report", "> KAIDO-ABANDON: not_a_bug\nWhy."],
    ["more on the line", "KAIDO-ABANDON: not_a_bug because\nWhy."],
    ["the rules repeated", ABANDON_RULES],
    ["a code block", "```\nKAIDO-ABANDON: not_a_bug\nWhy.\n```"],
  ])("ignores %s", (_, message) => {
    expect(readAbandon(message)).toBeNull()
  })

  it("keeps the explanation short, plain and free of secrets", () => {
    const read = readAbandon(
      `KAIDO-ABANDON: needs_person\nAsk sam@example.org\u202e about token=abc123def456. ${"x".repeat(3000)}`,
    )
    expect(read?.note.length).toBeLessThanOrEqual(1000)
    expect(read?.note).not.toContain("example.org")
    expect(read?.note).not.toContain("abc123def456")
    expect(read?.note).not.toContain("\u202e")
  })
})
