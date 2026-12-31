import { describe, expect, it } from "vitest"

import { registry } from "@/lib/core/actions/registry"

import { callOf } from "./call"
import type { Act } from "./types"

const pull = { repoId: "r1", number: 40 }

/** One of each kind of button, with all it can carry. */
const ACTS: { [Do in Act["do"]]: Extract<Act, { do: Do }> } = {
  approve: { do: "approve", number: 1, recommendation: "rec", delivery: "pr" },
  file: { do: "file", findingId: "f1", enableRepoId: "r1" },
  decide: {
    do: "decide",
    number: 1,
    decision: { kind: "fix", repoId: "r1" },
    notes: "30 days",
  },
  say: { do: "say", number: 1, text: "30 days" },
  triage: { do: "triage", number: 1 },
  reopen: { do: "reopen", number: 1 },
  hold: { do: "hold", number: 1 },
  resume: { do: "resume", number: 1 },
  app: { do: "app", number: 1, app: "shop" },
  move: { do: "move", number: 1, repoId: "r1", acceptPublic: true },
  without: { do: "without", runId: "run1" },
  stop: { do: "stop", runId: "run1", pull: true },
  retry: { do: "retry", runId: "run1", provider: "p1" },
  tool: { do: "tool", callId: "t1", always: false },
  decline: { do: "decline", callId: "t1" },
  access: { do: "access", ids: ["a1", "a2"] },
  no_access: { do: "no_access", ids: ["a1"] },
  merge: {
    do: "merge",
    pull: { ...pull, head: "abc1234", base: "main" },
    fix: true,
    fixFirst: false,
    acceptNoChecks: false,
    acceptMissing: [],
    acceptHold: "Not yet.",
  },
  opinion: { do: "opinion", pull },
  close_pull: {
    do: "close_pull",
    pull: { ...pull, head: "abc1234" },
    anyway: false,
  },
  fix_pull: { do: "fix_pull", pull },
  hold_pull: { do: "hold_pull", pull },
  resume_pull: { do: "resume_pull", pull },
  recheck: { do: "recheck", repoId: "r1" },
  resume_fixer: { do: "resume_fixer" },
  open: { do: "open", url: "https://github.com/acme/shop" },
}

/** Only a person's own browser may do these. */
const IN_THE_BROWSER = ["tool", "access", "recheck", "open"]

describe("a button", () => {
  it.each(Object.values(ACTS))("$do is an action of the registry", (act) => {
    const call = callOf(act)
    if (IN_THE_BROWSER.includes(act.do)) return expect(call).toBeNull()
    const action = registry.find(({ name }) => name === call!.action)
    const read = action!.input.safeParse(call!.input)
    expect(read.error?.issues ?? []).toEqual([])
    // Nothing that a button carries is dropped on the way.
    expect(Object.keys(read.data as object)).toEqual(
      expect.arrayContaining(Object.keys(call!.input)),
    )
  })
})
