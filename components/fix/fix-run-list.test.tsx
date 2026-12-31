import { renderToStaticMarkup } from "react-dom/server"
import { expect, it } from "vitest"

import { stateView } from "@/lib/core/state/issue"
import type { State } from "@/lib/core/state/types"

import { FixRunList } from "./fix-run-list"
import type { RunSession } from "./ran-on"

const shown = (
  state: Pick<State, "state" | "reason">,
  session: RunSession = { sessionUrl: null, ranOn: null },
) =>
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
          ...session,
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

it("names the provider of a run's session and links to the session", () => {
  const at = (session: RunSession) =>
    shown({ state: "fixing", reason: "working" }, session)
  const sessionUrl = "https://sessions.example/1"
  const linked = at({ sessionUrl, ranOn: { provider: "OpenAI" } })
  expect(linked).toContain(`href="${sessionUrl}"`)
  expect(linked).toContain("OpenAI ↗")
  // From before Kaido kept the provider.
  expect(at({ sessionUrl, ranOn: null })).toContain("Open session ↗")
  // A provider without a page for its sessions, and an address that is no link.
  for (const url of [null, "javascript:alert(1)"]) {
    const plain = at({ sessionUrl: url, ranOn: { provider: "OpenCode" } })
    expect(plain).toContain("OpenCode")
    expect(plain).not.toContain("↗")
    expect(plain).not.toContain("javascript:")
  }
})
