import { describe, expect, it } from "vitest"

import { OUTSIDE } from "@/lib/strings/fix"

import {
  ABANDON_RULES,
  keepEnd,
  NOTE_MAX,
  readAbandon,
  readSaid,
} from "./abandon"
import { ASK_MARK, readAsk } from "./ask"

const ASK = [
  "KAIDO-ASK: Should dark mode follow the system?",
  "Why: The docs settle neither.",
  "Done: The colours are pushed.",
  "Recommended: Follow the system | The toggle goes away.",
  "Option: Keep the toggle | It stays, with one more choice.",
].join("\n")

const PARTS = {
  question: "Should dark mode follow the system?",
  why: "The docs settle neither.",
  done: "The colours are pushed.",
  answers: [
    {
      answer: "Follow the system",
      then: "The toggle goes away.",
      recommended: true,
    },
    {
      answer: "Keep the toggle",
      then: "It stays, with one more choice.",
      recommended: false,
    },
  ],
}

const said = (message: string) =>
  readSaid(readAbandon(`KAIDO-ABANDON: needs_person\n${message}`)!.note)

describe("the question apart from a session's note", () => {
  it("is asked for in the rules", () => {
    expect(ABANDON_RULES).toContain(ASK_MARK)
  })

  it("takes the question, the reason, the answers and what is done", () => {
    expect(said(`I looked.\n\nconst a = 1\n\n${ASK}`)).toEqual({
      advice: null,
      ask: PARTS,
      note: "I looked.\n\nconst a = 1",
    })
  })

  it("leaves a note without one as it is", () => {
    const note = "I looked.\nOption: none | really\nWhich one, A or B?"
    expect(readAsk(note)).toEqual({ ask: null, note })
    expect(readAsk(null)).toEqual({ ask: null, note: null })
    const empty = `${ASK_MARK}\nOption: A | It is A.`
    expect(readAsk(empty)).toEqual({ ask: null, note: empty })
  })

  it("stands beside the advice to close", () => {
    expect(said(`KAIDO-CLOSE: wont_fix It is meant so.\n${ASK}`)).toEqual({
      advice: { reason: "wont_fix", why: "It is meant so." },
      ask: PARTS,
      note: null,
    })
  })

  it("survives a note that is too long", () => {
    const { ask, note } = said(`${"finding\n".repeat(900)}${ASK}`)
    expect(ask).toEqual(PARTS)
    expect(note!.length).toBeLessThan(NOTE_MAX)
    expect(keepEnd(`${"finding\n".repeat(900)}${ASK}`, 1000)).toContain(ASK)
  })

  it("takes a step without answers, over more than one line", () => {
    expect(
      readAsk(
        "Why.\nKAIDO-ASK: Add the key.\nIt goes under Settings.\nKAIDO-REPOSITORY: acme/core",
      ),
    ).toEqual({
      ask: {
        question: "Add the key. It goes under Settings.",
        why: null,
        done: null,
        answers: [],
      },
      note: "Why.\nKAIDO-REPOSITORY: acme/core",
    })
  })

  it("reads one from before it said why", () => {
    const { ask } = readAsk("KAIDO-ASK: Which?\nDone: Half.\nOption: A | It.")
    expect(ask).toMatchObject({ question: "Which?", why: null, done: "Half." })
  })

  it("recommends one, and loses no line it does not know", () => {
    const { ask, note } = readAsk(
      "KAIDO-ASK: Which?\n- Recommended: A\n- Recommended: B | It is B.\nOption: | nothing\nBy the way.",
    )
    expect(ask?.answers).toEqual([
      { answer: "A", then: null, recommended: true },
      { answer: "B", then: "It is B.", recommended: false },
    ])
    expect(note).toBe("By the way.")
  })

  it("reads what Kaido asks itself after 3 days", () => {
    const { ask, note } = readAsk(
      OUTSIDE.question("a machine", null, true, OUTSIDE.answer),
    )
    expect(ask?.answers.map(({ answer }) => answer)).toEqual(["Retry", "Wait"])
    expect(note).toContain("It waits for: a machine")
  })
})
