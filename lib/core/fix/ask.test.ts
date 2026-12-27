import { describe, expect, it } from "vitest"

import { ASK as FORM, askLine } from "@/test/ask"

import { ABANDON_RULES, NOTE_MAX, readAbandon, readSaid } from "./abandon"
import {
  ASK_MARK,
  askJsonSchema,
  inWords,
  ISSUE_ASKS,
  PULL_ASKS,
  readAsk,
  readForm,
} from "./ask"

const said = (message: string) =>
  readSaid(readAbandon(`KAIDO-ABANDON: needs_person\n${message}`)!.note)
const form = (over: object) => readForm({ ...FORM, ...over }, ISSUE_ASKS)

describe("the form of a question", () => {
  it("is asked for in the rules, and its example has every field", () => {
    expect(ABANDON_RULES).toContain(ASK_MARK)
    for (const field of ["summary", "question", "recommended", "options"]) {
      expect(ABANDON_RULES).toContain(`"${field}"`)
    }
    for (const action of ISSUE_ASKS) expect(ABANDON_RULES).toContain(action)
  })

  it("is read apart from the note", () => {
    expect(said(`I looked.\n\nconst a = {}\n\n${askLine()}`)).toMatchObject({
      ask: FORM,
      problems: [],
      note: "I looked.\n\nconst a = {}",
    })
  })

  it("may be spread over lines, in a code block, with more after it", () => {
    const wide = `${ASK_MARK}\n\`\`\`json\n${JSON.stringify(FORM, null, 2)}\n\`\`\`\nKAIDO-REPOSITORY: acme/core`
    expect(readAsk(`Why.\n${wide}`)).toMatchObject({
      ask: FORM,
      note: "Why.\nKAIDO-REPOSITORY: acme/core",
    })
  })

  it("survives a note that is too long", () => {
    const { ask, note } = said(`${"finding\n".repeat(900)}${askLine()}`)
    expect(ask).toEqual(FORM)
    expect(note!.length).toBeLessThanOrEqual(NOTE_MAX)
  })

  it.each([
    ["summary", { summary: undefined }, "summary: is missing"],
    ["question", { question: null }, "question: is missing"],
    ["recommended", { recommended: undefined }, "recommended: is missing"],
    ["a comment's answer", { recommended: { action: "comment" } }, "answer"],
    [
      "an action from the list",
      { recommended: { action: "deploy" } },
      "one of",
    ],
    [
      "one that is not for an issue",
      { recommended: { action: "merge" } },
      "one",
    ],
  ])("names what is wrong: %s", (_, over, problem) => {
    const { ask, draft, problems } = form(over)
    expect(ask).toBeNull()
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain(problem)
    // What is right is kept.
    expect(Object.keys(draft).length).toBeGreaterThanOrEqual(3)
  })

  it("drops an option outside the list, or a second time, and keeps the rest", () => {
    const { ask } = form({
      options: [
        { action: "delete_everything" },
        { action: "merge" },
        { action: "comment" },
        FORM.recommended,
        { action: "hold" },
        { action: "hold" },
      ],
    })
    expect(ask?.options).toEqual([{ action: "hold" }])
  })

  it("holds no secrets, and no more than one line each", () => {
    const { ask } = form({ question: "Use\nkd_live_9fQ2xT7mWc3LpV8aNz41?" })
    expect(ask?.question).toBe("Use [redacted]?")
  })

  it("says that it is no JSON, or not there", () => {
    expect(
      readAsk(`Why.\n${ASK_MARK} {"summary": oops}`).problems[0],
    ).toContain("not valid JSON")
    expect(readAsk("Which one?")).toMatchObject({
      ask: null,
      note: "Which one?",
      problems: [expect.stringContaining("missing")],
    })
    expect(readAsk(null).note).toBeNull()
  })

  it("offers a pull request only what can be done with one", () => {
    const merge = { ...FORM, recommended: { action: "merge" }, options: [] }
    expect(readForm(merge, PULL_ASKS).ask).toMatchObject(merge)
    expect(readForm(FORM, PULL_ASKS).ask).toBeNull()
  })

  it("goes to the next session in words", () => {
    const words = inWords(`I looked.\n${askLine()}`)
    expect(words).toContain("Question: May the fixer go on?")
    expect(words).toContain("Recommended: Yes, go on: It goes on.")
    expect(words).not.toContain("{")
    expect(inWords("Which one?")).toBe("Which one?")
  })

  it("is a tool's schema without what a strict tool refuses", () => {
    const schema = askJsonSchema(PULL_ASKS)
    expect(schema).toMatchObject({ additionalProperties: false })
    const text = JSON.stringify(schema)
    expect(text).not.toMatch(/maxLength|minLength|maxItems/)
    expect(text).toContain("close_pull_request")
    expect(text).not.toContain("close_wont_fix")
  })
})

describe("a question from before there was a form", () => {
  const LINES = [
    "KAIDO-ASK: Should dark mode follow the system?",
    "Why: The docs settle neither.",
    "Done: The colours are pushed.",
    "Recommended: Follow the system | The toggle goes away.",
    "Option: Keep the toggle | It stays.",
  ].join("\n")

  it("is a form without its summary", () => {
    const { ask, draft, problems, note } = said(`I looked.\n${LINES}`)
    expect(ask).toBeNull()
    expect(problems).toEqual(["summary: is missing"])
    expect(note).toBe("I looked.")
    expect(draft).toEqual({
      question: "Should dark mode follow the system?",
      why: "The docs settle neither.",
      done: "The colours are pushed.",
      recommended: {
        action: "comment",
        answer: "Follow the system",
        then: "The toggle goes away.",
      },
      options: [
        { action: "comment", answer: "Keep the toggle", then: "It stays." },
      ],
    })
  })

  it("stands beside the advice to close", () => {
    expect(
      said(`KAIDO-CLOSE: wont_fix It is meant so.\n${LINES}`),
    ).toMatchObject({
      advice: { reason: "wont_fix", why: "It is meant so." },
      note: null,
    })
  })

  it("loses no line it does not know", () => {
    const { draft, note } = readAsk(
      "Why.\nKAIDO-ASK: Add the key.\nIt goes under Settings.\nOption: | nothing\nBy the way.",
    )
    expect(draft.question).toBe("Add the key. It goes under Settings.")
    expect(note).toBe("Why.\nBy the way.")
  })
})
