import { describe, expect, it } from "vitest"

import { askSchema } from "@/lib/core/contracts/ask"
import { PULL_ASK } from "@/lib/strings/pulls"

import { pullAsk } from "./ask"

const pull: Parameters<typeof pullAsk>[0] = {
  title: "Pin the runner",
  base: "main",
  form: null,
  opinion: null,
  hold: null,
  close: null,
  red: false,
  fixable: true,
  stuck: false,
  fixerAsks: false,
  waitsFor: null,
}
const opinion = (verdict: string) => ({ verdict, summary: "It pins Node 24." })

describe("what is asked about a pull request", () => {
  it.each<[string, Partial<typeof pull>, string]>([
    ["green", {}, "merge"],
    ["red", { red: true }, "fix"],
    ["red, where nobody may fix it", { red: true, fixable: false }, "hold"],
    ["one to close", { opinion: opinion("close") }, "close_pull_request"],
    ["closed by the fixer's word", { close: "x" }, "close_pull_request"],
    ["a step first", { opinion: opinion("step") }, "hold"],
    ["on hold", { hold: "Move the data." }, "hold"],
    ["stuck", { stuck: true }, "fix"],
    ["a fixer that asks", { fixerAsks: true }, "hold"],
  ])("is always whole: %s", (_, change, action) => {
    const ask = pullAsk({ ...pull, ...change })
    expect(askSchema.safeParse(ask).success).toBe(true)
    expect(ask.recommended.action).toBe(action)
    expect(ask.options.map((option) => option.action)).not.toContain(action)
  })

  it("takes the session's words, and adds what is missing", () => {
    const form = {
      question: "Is the key renewed?",
      recommended: { action: "merge", then: "It is merged." },
    }
    expect(pullAsk({ ...pull, form, opinion: opinion("step") })).toMatchObject({
      ...form,
      summary: "It pins Node 24.",
    })
    expect(pullAsk({ ...pull, form: { question: 7 } }).question).toBe(
      PULL_ASK.question.merge,
    )
  })
})
