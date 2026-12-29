import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { FixRunList, type FixRunRow } from "./fix-run-list"

const shown = (row: Partial<FixRunRow>) =>
  renderToStaticMarkup(
    <FixRunList
      runs={[
        {
          id: "run4",
          number: 4,
          state: "abandoned",
          strategy: "pr",
          step: "fix",
          reproduceOnly: false,
          issueNumber: 1,
          repo: "acme/study",
          ...row,
        },
      ]}
    />,
  )

describe("a run that asked something, in a list", () => {
  it.each(["paused", "abandoned"] as const)(
    "%s: waits only while it does",
    (state) => {
      expect(shown({ state, question: "waiting" })).toContain(
        "Waiting for your answer",
      )
      for (const [question, word] of [
        ["answered", "Answered"],
        ["ended", "Ended"],
      ] as const) {
        const html = shown({ state, question })
        expect(html).toContain(word)
        expect(html).not.toMatch(/waiting/i)
      }
    },
  )

  it("shows a run without a question as it ended", () => {
    expect(shown({ question: null })).toContain("Ended without a change")
  })
})
