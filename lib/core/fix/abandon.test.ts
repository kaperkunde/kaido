import { describe, expect, it } from "vitest"

import {
  ABANDON_RULES,
  CLOSE_RULE,
  NOTE_CUT,
  NOTE_MAX,
  readAbandon,
  readCloseAdvice,
} from "./abandon"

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

  const advised = (line: string, rest = "Close it, or build it?") =>
    readCloseAdvice(
      readAbandon(`KAIDO-ABANDON: needs_person\n${line}\n${rest}`)!.note,
    )

  it.each([
    ["wont_fix", "wont_fix"],
    ["not_a_bug", "not_a_bug"],
    ["already_fixed", "fixed"],
  ])("takes the advice to close as %s", (said, reason) => {
    expect(advised(`KAIDO-CLOSE: ${said} It is meant so.`)).toEqual({
      advice: { reason, why: "It is meant so." },
      note: "Close it, or build it?",
    })
  })

  it.each([
    ["another reason", "KAIDO-CLOSE: spam It is spam."],
    ["no why", "KAIDO-CLOSE: wont_fix"],
    ["the rules repeated", CLOSE_RULE],
    ["a line further down", "I looked.\nKAIDO-CLOSE: wont_fix It is so."],
  ])("takes no advice from %s", (_, line) => {
    expect(advised(line).advice).toBeNull()
    expect(advised(line).note).toContain(line)
  })

  it("keeps the advice of a long note, and one without more words", () => {
    const { advice, note } = advised(
      "KAIDO-CLOSE: wont_fix It is so.",
      "finding\n".repeat(900),
    )
    expect(advice?.why).toBe("It is so.")
    expect(note!.length).toBeLessThanOrEqual(NOTE_MAX)
    expect(advised("KAIDO-CLOSE: wont_fix It is so.", "").note).toBe(
      "It is so.",
    )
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
