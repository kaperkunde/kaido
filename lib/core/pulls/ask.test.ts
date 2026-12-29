import { describe, expect, it } from "vitest"

import { askSchema } from "@/lib/core/contracts/ask"
import { PULL_ASK } from "@/lib/strings/pulls"

import { pullAsk } from "./ask"
import type { Step } from "./hold"

const pull: Parameters<typeof pullAsk>[0] = {
  title: "Pin the runner",
  form: null,
  change: null,
  know: [],
  verdict: null,
  step: null,
  close: false,
  red: false,
  green: true,
  toFix: false,
  dropped: false,
  fixable: true,
  failing: [],
  hadFixer: true,
  stuck: false,
  fixerAsks: false,
}
const step: Step = { text: "Move the data.", question: null, more: null }

describe("what is asked about a pull request", () => {
  it.each<[string, Partial<typeof pull>, string]>([
    ["green", {}, "merge"],
    ["red", { red: true }, "fix"],
    ["red, where nobody may fix it", { red: true, fixable: false }, "hold"],
    ["one to close", { verdict: "close" }, "close_pull_request"],
    ["closed by the fixer's word", { close: true }, "close_pull_request"],
    ["a step first", { verdict: "step", step }, "hold"],
    ["a step without an opinion", { step }, "hold"],
    ["stuck", { stuck: true }, "fix"],
    ["a fixer that asks", { fixerAsks: true }, "hold"],
    ["to put right", { verdict: "fix", toFix: true }, "fix"],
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
      change: one.repeat(420),
      know: ["Waits.", `${one.repeat(420)}!`],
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

  it("asks whether the step is done, not whether to merge", () => {
    const asked = (over: Partial<Step>, form: unknown = null) =>
      pullAsk({ ...pull, form, verdict: "step", step: { ...step, ...over } })
    // In the words of whoever named the step.
    const question = "Is the new privacy notice online?"
    expect(asked({ question })).toMatchObject({
      question,
      recommended: { action: "hold" },
      options: [{ action: "merge" }, { action: "close_pull_request" }],
    })
    expect(
      asked({}, { question, recommended: { action: "merge" } }).question,
    ).toBe(question)
    // Else about the step itself, never "Can you see to it?".
    expect(asked({}).question).toBe("Is this done: “Move the data”?")
    // One that is a question ends once.
    expect(asked({ text: "Is the data moved?" }).question).toBe(
      "Is this done: “Is the data moved”?",
    )
    const long = "Move the data. ".repeat(20).trim()
    expect(asked({ text: long })).toMatchObject({
      question: PULL_ASK.thatStep,
      why: expect.stringContaining("Move the data."),
    })
  })

  it("sends it back only where the fixer had it", () => {
    const red = { ...pull, red: true }
    expect(pullAsk(red).question).toBe("Send it back to the fixer?")
    expect(pullAsk({ ...red, hadFixer: false }).question).toBe(
      "Send it to the fixer?",
    )
  })

  it("says once how the checks went", () => {
    const know = [PULL_ASK.passed]
    expect(pullAsk({ ...pull, know, change: "It pins Node." }).why).toBe(
      PULL_ASK.passed,
    )
    const change = "It pins Node, and all checks passed."
    expect(pullAsk({ ...pull, know, change }).why).toBeUndefined()
    const form = {
      why: "The checks are green.",
      recommended: { action: "merge" },
    }
    expect(pullAsk({ ...pull, know, form }).why).toBe(form.why)
  })

  it("takes the session's words, and adds what is missing", () => {
    const form = {
      question: "Is the key renewed?",
      recommended: { action: "merge", then: "It is merged." },
    }
    expect(
      pullAsk({ ...pull, form, change: "It pins Node 24." }),
    ).toMatchObject({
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
    ["fix", "a step comes first", { red: true, step }, "hold", "hold"],
    ["merge", "it is stuck", { stuck: true }, "fix", "retry"],
    ["merge", "a fix run asks", { fixerAsks: true }, "hold", "fixer"],
    ["fix", "nothing is wrong", {}, "merge", "merge"],
  ])(
    "asks to %s no more where %s",
    (action, _, change, recommended, question) => {
      const ask = pullAsk({ ...pull, ...change, form: says(action) })
      expect(ask.question).toBe(
        change.step
          ? PULL_ASK.step(change.step.text)
          : PULL_ASK.question[question as keyof typeof PULL_ASK.question],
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
