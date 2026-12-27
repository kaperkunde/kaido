import type { Ask } from "@/lib/core/contracts/ask"

/** A whole form, as a session fills it in when it needs a person. */
export const ASK: Ask = {
  summary: "Exports leave out attachments.",
  question: "May the fixer go on?",
  recommended: { action: "comment", answer: "Yes, go on", then: "It goes on." },
  options: [{ action: "close_wont_fix" }],
}

export const askLine = (ask: unknown = ASK) =>
  `KAIDO-ASK: ${JSON.stringify(ask)}`

/** A last message with that form at its end. */
export const withAsk = (message: string, ask: unknown = ASK) =>
  `${message}\n${askLine(ask)}`
