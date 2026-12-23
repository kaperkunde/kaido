import { describe, expect, it } from "vitest"

import { ABANDON_RULES, NOTE_CUT, NOTE_MAX, readAbandon } from "./abandon"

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
        note: "The export already handles this.\nSee the test.",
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

  it("keeps the whole note and its lines", () => {
    const note = `I looked.\n\nA) a toggle\nB) follow the system\n\n${"w".repeat(3000)}\nWhich one, A or B?`
    expect(readAbandon(`KAIDO-ABANDON: needs_person\r\n${note}`)?.note).toBe(
      note,
    )
  })

  it("cuts a long note at its start, keeps the question and says so", () => {
    const read = readAbandon(
      `KAIDO-ABANDON: needs_person\nStart here.\n${"finding\n".repeat(900)}Which one, A or B?`,
    )
    expect(read?.note.length).toBeLessThanOrEqual(NOTE_MAX)
    expect(read?.note.startsWith(`${NOTE_CUT}\n`)).toBe(true)
    expect(read?.note.endsWith("Which one, A or B?")).toBe(true)
    expect(read?.note).not.toContain("Start here.")
  })

  it("keeps the explanation plain and free of secrets", () => {
    const read = readAbandon(
      `KAIDO-ABANDON: needs_person\nAsk sam@example.org\u202e about token=abc123def456. ${"x".repeat(3000)}`,
    )
    expect(read?.note.length).toBeLessThanOrEqual(NOTE_MAX)
    expect(read?.note).not.toContain("example.org")
    expect(read?.note).not.toContain("abc123def456")
    expect(read?.note).not.toContain("\u202e")
  })
})
