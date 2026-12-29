import { describe, expect, it } from "vitest"

import {
  answerProblem,
  fittingWords,
  questionProblem,
  shortLabel,
  summaryOr,
  summaryProblem,
  wordProblems,
} from "./words"

describe("the words on a card", () => {
  it.each([
    ["Move this issue to the website and fix it there?", null],
    ["Fix this", "question mark"],
    ["It is broken. Fix this?", "one sentence"],
    ["Shall I go on?", '"I"'],
    ["Change lib/core/fix/tick.ts?", "file"],
    [`${"a ".repeat(100)}?`, "characters"],
  ])("question: %s", (text, problem) => {
    if (problem) expect(questionProblem(text)).toContain(problem)
    else expect(questionProblem(text)).toBeNull()
  })

  it.each([
    ["Exports are empty. Files over 10 MB are the cause.", null],
    ["One. Two. Three. Four.", "3 sentences"],
    ["I found that exports are empty.", '"I"'],
    ["The cause is in src/export.ts.", "file"],
    ["The app is on version 3.2, i.e. the newest.", null],
  ])("summary: %s", (text, problem) => {
    if (problem) expect(summaryProblem(text)).toContain(problem)
    else expect(summaryProblem(text)).toBeNull()
  })

  it("answer: four words, and never explained", () => {
    expect(answerProblem("Move to website")).toBeNull()
    expect(answerProblem("Yes, but only for new users")).toContain("4 words")
    expect(shortLabel("Yes, but only for new users")).toBe("Yes, but only for…")
    expect(shortLabel("30 days")).toBe("30 days")
  })

  it("names each field, so that a session can put it right", () => {
    expect(
      wordProblems({
        summary: "I looked.",
        question: "Go on",
        recommended: {
          action: "comment",
          answer: "Yes, do all of it at once",
        },
        options: [{ action: "comment", answer: "No, I would not" }],
      }).map((line) => line.split(":")[0]),
    ).toEqual(["summary", "question", "recommended.answer", "options.0.answer"])
  })

  it("leaves out what does not fit the second time", () => {
    expect(
      fittingWords({
        summary: "I looked.",
        question: "Go on",
        recommended: { action: "fix" },
        options: [
          { action: "comment", answer: "Yes, do all of it at once" },
          { action: "comment", answer: "Later" },
        ],
      }),
    ).toEqual({
      recommended: { action: "fix" },
      options: [{ action: "comment", answer: "Later" }],
    })
    expect(summaryOr("I looked.", "Exports are empty. They fail.")).toBe(
      "Exports are empty. They fail.",
    )
  })
})
