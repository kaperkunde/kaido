import { z } from "zod"

/**
 * The form an agent fills in to ask a person something, the same for every
 * agent: the fixer, the AI issue reviewer and the pull request fixer. Kaido
 * shows it as one card. An option only offers a button: nothing happens until a
 * person presses it.
 */

/** What a button can do. `comment` sends its answer to the fixer. */
export const ASK_ACTIONS = [
  "comment",
  "fix",
  "hold",
  "close_fixed",
  "close_wont_fix",
  "close_not_a_bug",
  "close_spam",
  "ask_reporter",
  "duplicate",
  "merge",
  "close_pull_request",
] as const
export type AskAction = (typeof ASK_ACTIONS)[number]

/** Other answers beside the recommended one. */
export const OPTIONS_MAX = 3

/** The longest each text may be, in characters. */
export const ASK_MAX = { text: 400, answer: 200, then: 300 }

/**
 * Counted in characters, as JSON Schema does: zod's own `max` counts UTF-16
 * units, of which an emoji has two, and would refuse what the schema allows.
 */
const words = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .refine((text) => [...text].length <= max, {
      message: `Too big: expected at most ${max} characters`,
    })
    .meta({ maxLength: max })

export const askOptionSchema = z
  .object({
    action: z
      .enum(ASK_ACTIONS)
      .describe(
        "What the button does. comment: sends answer to the fixer, which goes on with it.",
      ),
    answer: words(ASK_MAX.answer)
      .optional()
      .describe("For comment: the answer, ready to send. It is on the button."),
    then: words(ASK_MAX.then)
      .optional()
      .describe("What happens with this choice, in one sentence."),
  })
  .superRefine(({ action, answer }, ctx) => {
    if (action === "comment" && !answer) {
      ctx.addIssue({
        code: "custom",
        path: ["answer"],
        message: "is required with the action comment",
      })
    }
  })
export type AskOption = z.infer<typeof askOptionSchema>

export const askSchema = z.object({
  summary: words(ASK_MAX.text).describe(
    "What this is about, in one or two sentences, for somebody who does not remember it.",
  ),
  question: words(ASK_MAX.text).describe(
    "What the person should do or answer, in one sentence.",
  ),
  why: words(ASK_MAX.text)
    .optional()
    .describe("Why it cannot go on without the person, in one sentence."),
  done: words(ASK_MAX.text)
    .optional()
    .describe("What was finished and checked already, in one sentence."),
  recommended: askOptionSchema.describe("The choice you would make."),
  options: z
    .array(askOptionSchema)
    .max(OPTIONS_MAX)
    .default([])
    .describe("Other choices the person may want."),
})
export type Ask = z.infer<typeof askSchema>

/** What there is of one that is not complete. */
export const askDraftSchema = askSchema.extend({
  summary: askSchema.shape.summary.optional(),
  question: askSchema.shape.question.optional(),
  recommended: askOptionSchema.optional(),
  options: z.array(askOptionSchema).max(OPTIONS_MAX).optional(),
})
export type AskDraft = z.infer<typeof askDraftSchema>
