import { describe, expect, it } from "vitest"

import { endedOnLimit, limitInError, resetIn, saysLimit } from "./limit"

const now = new Date("2026-12-22T16:48:00Z") // a Tuesday

describe("what says that the account is out of usage", () => {
  it.each([
    "You've hit your session limit · resets 3:45pm",
    "You’ve hit your weekly limit · resets Mon 12:00am",
    "You've hit your Opus limit · resets 3:45pm",
    "You've hit your limit",
    "Usage limit reached · limit resets 3:45pm",
    "Claude AI usage limit reached",
    "You're out of usage credits",
    "You've hit your monthly spend limit",
    "Credit balance is too low",
  ])("%s", (text) => {
    expect(saysLimit(text)).toBe(true)
  })

  it.each([
    "You've used 85% of your session limit · resets 3:45pm",
    "Usage limit reached · wrapping up · limit resets 3:45pm",
    "I fixed the message “You've hit your session limit”.",
    "The rate limit of the API was the cause.",
  ])("not: %s", (text) => {
    expect(saysLimit(text)).toBe(false)
  })

  it("is found inside a refusal, but not in any other one", () => {
    expect(
      limitInError("The API answered 429 (You've hit your weekly limit).", now),
    ).not.toBeNull()
    expect(
      limitInError("Too many requests to the sessions API.", now),
    ).toBeNull()
  })

  it("comes from the session's record too, while that lasts", () => {
    const poll = {
      state: "turn_ended" as const,
      lastMessage: { text: "Looking at the tests now." },
      limitedUntil: "2026-12-22T18:40:00Z",
    }
    expect(endedOnLimit(poll, false, now)?.resetsAt?.toISOString()).toBe(
      "2026-12-22T18:40:00.000Z",
    )
    expect(endedOnLimit(poll, true, now)).toBeNull()
    expect(
      endedOnLimit(poll, false, new Date("2026-12-22T19:00:00Z")),
    ).toBeNull()
  })
})

describe("the reset time in the words", () => {
  it.each([
    ["resets 6:40pm", "2026-12-22T18:40:00.000Z"],
    ["resets 3pm", "2026-12-23T15:00:00.000Z"],
    ["resets Mon 12:00am", "2026-12-28T00:00:00.000Z"],
    ["resets Jan 2, 3pm (UTC)", "2027-01-02T15:00:00.000Z"],
    ["resets Dec 24 at 12:30am", "2026-12-24T00:30:00.000Z"],
  ])("%s", (text, at) => {
    expect(resetIn(text, now)?.toISOString()).toBe(at)
  })

  it.each([
    "resets soon",
    "resets Dec 1, 3pm",
    "resets 25:00pm",
    "resets 3pm (Europe/Paris)",
  ])("not from: %s", (text) => {
    expect(resetIn(text, now)).toBeNull()
  })
})
