import { describe, expect, it } from "vitest"

import { askSchema } from "@/lib/core/contracts/ask"
import { HOLD, PULL_ASK } from "@/lib/strings/pulls"

import { pullAsk } from "./ask"

const pull: Parameters<typeof pullAsk>[0] = {
  title: "Pin the runner",
  form: null,
  opinion: null,
  hold: null,
  close: null,
  red: false,
  green: true,
  onGithub: false,
  toFix: false,
  dropped: false,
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
    ["to put right", { opinion: opinion("fix"), toFix: true }, "fix"],
  ])("is always whole: %s", (_, change, action) => {
    const ask = pullAsk({ ...pull, ...change })
    expect(askSchema.safeParse(ask).success).toBe(true)
    expect(ask.recommended.action).toBe(action)
    expect(ask.options.map((option) => option.action)).not.toContain(action)
  })

  it("is about its title where there is nothing more to say", () => {
    expect(pullAsk(pull).summary).toBe("Pin the runner")
  })

  // As JSON Schema counts them, which is what an agent's answer is checked by.
  it.each([
    ["letters", "a"],
    ["emoji", "😀"],
  ])("cuts each text that is too long, whole %s only", (_, one) => {
    const ask = pullAsk({
      ...pull,
      opinion: { verdict: "merge", summary: one.repeat(420) },
      waitsFor: `Waits. ${one.repeat(420)}!`,
    })
    expect(ask.summary).toBe(`${one.repeat(399)}…`)
    expect([...ask.why!]).toHaveLength(400)
    expect(ask.why).toMatch(new RegExp(`${one}…$`, "u"))
    expect(askSchema.safeParse(ask).success).toBe(true)
    expect(pullAsk({ ...pull, title: one.repeat(400) }).summary).toBe(
      one.repeat(400),
    )
  })

  it("keeps a form whose emoji are within the limit", () => {
    const summary = "😀".repeat(400)
    expect(pullAsk({ ...pull, form: { summary } }).summary).toBe(summary)
    expect(askSchema.shape.summary.safeParse(`${summary}!`).success).toBe(false)
  })

  it("gives the reason to close once", () => {
    const long = "Nothing uses it. ".repeat(30).trim()
    const cut = pullAsk({
      ...pull,
      opinion: { verdict: "close", summary: long },
      waitsFor: HOLD.close(long),
    })
    expect(cut).not.toHaveProperty("why")
    const summary = "Nothing uses it."
    const ask = pullAsk({
      ...pull,
      opinion: { verdict: "close", summary },
      waitsFor: HOLD.close(summary),
    })
    expect(ask).toMatchObject({ summary })
    expect(ask).not.toHaveProperty("why")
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

  const says = (action: string) => ({
    question: "All good, merge it?",
    why: "I pushed it.",
    recommended: { action },
    options: [{ action: "merge" }, { action: "fix" }],
  })
  it.each<[string, string, Partial<typeof pull>, string, string]>([
    ["merge", "checks fail", { red: true }, "fix", "fix"],
    ["merge", "a fork is red", { red: true, fixable: false }, "hold", "hold"],
    ["fix", "a step comes first", { red: true, hold: "x" }, "hold", "hold"],
    ["merge", "it is stuck", { stuck: true }, "fix", "retry"],
    ["merge", "a fix run asks", { fixerAsks: true }, "hold", "fixer"],
    ["fix", "nothing is wrong", {}, "merge", "merge"],
  ])(
    "asks to %s no more where %s",
    (action, _, change, recommended, question) => {
      const ask = pullAsk({ ...pull, ...change, form: says(action) })
      expect(ask.question).toBe(
        PULL_ASK.question[question as keyof typeof PULL_ASK.question],
      )
      expect(ask.recommended.action).toBe(recommended)
    },
  )

  it("offers only what can be done, with the question for it", () => {
    const { question: _, ...form } = says("close_pull_request")
    expect(pullAsk({ ...pull, form })).toMatchObject({
      question: PULL_ASK.question.close_pull_request,
      recommended: { action: "close_pull_request" },
      options: [{ action: "merge" }],
    })
    // Without an answer to it, nobody knows which button that would be.
    expect(
      pullAsk({ ...pull, form: { question: "Which one?" } }).question,
    ).toBe(PULL_ASK.question.merge)
  })
})
