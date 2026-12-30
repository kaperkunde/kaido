import type { PauseView } from "@/lib/core/fix/usage"
import { stateView } from "@/lib/core/state/issue"
import { paths } from "@/lib/core/urls"
import { BUTTON, FIXER_CARD } from "@/lib/strings/cards"

import type { CardView } from "./types"

/** The fixer itself, while no new fix starts: why, and the way to let them. */
export function fixerCard(pause: PauseView): CardView {
  const byPerson = pause.reason === "person"
  const at = pause.trying ? null : (pause.resetsAt ?? pause.triesAt)
  return {
    of: "fixer",
    key: "fixer",
    name: FIXER_CARD.name,
    href: paths.fixRuns(),
    badge: null,
    title: FIXER_CARD.title,
    state: stateView({
      state: byPerson ? "on_hold" : "waiting",
      reason: byPerson ? "held" : "usage",
      owner: "fixer",
      next: byPerson ? "you" : "nobody",
      what: pause.by,
      since: pause.since,
    }),
    summary: byPerson
      ? FIXER_CARD.byPerson
      : pause.trying
        ? FIXER_CARD.trying
        : pause.percent !== null
          ? FIXER_CARD.near(pause.percent)
          : FIXER_CARD.reached,
    until: at && {
      words: pause.resetsAt ? FIXER_CARD.goesOn : FIXER_CARD.triesAgain,
      at: at.toISOString(),
    },
    question: null,
    answers: [],
    actions: pause.trying
      ? []
      : [
          {
            kind: "resume",
            label: byPerson ? BUTTON.resume : BUTTON.tryNow,
            act: { do: "resume_fixer" },
          },
        ],
    talk: null,
  }
}
