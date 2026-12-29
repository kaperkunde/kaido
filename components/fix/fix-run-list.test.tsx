import { renderToStaticMarkup } from "react-dom/server"
import { expect, it } from "vitest"

import { stateView } from "@/lib/core/state/issue"
import type { State } from "@/lib/core/state/types"

import { FixRunList } from "./fix-run-list"

const shown = (state: Pick<State, "state" | "reason">) =>
  renderToStaticMarkup(
    <FixRunList
      runs={[
        {
          id: "run4",
          number: 4,
          strategy: "pr",
          reproduceOnly: false,
          issueNumber: 1,
          repo: "acme/study",
          view: stateView({
            ...state,
            owner: "fixer",
            next: "you",
            what: null,
            since: null,
          }),
        },
      ]}
    />,
  )

it("says what a run is at in the words of the card", () => {
  expect(shown({ state: "needs_you", reason: "question" })).toContain(
    "Fixer needs you",
  )
  const ended = shown({ state: "done", reason: "no_change" })
  expect(ended).toContain("Done")
  expect(ended).toContain("nothing to change")
})
