import { z } from "zod"

import { READS_MAX, TOOLS_MAX } from "./reads"

/**
 * The fixed verdict set, shared by the AI issue reviewer (its forced tool),
 * the human picker and the MCP tools.
 */

export const closeReasonSchema = z.enum([
  "fixed",
  "wont_fix",
  "not_a_bug",
  "spam",
])
export type CloseReasonInput = z.infer<typeof closeReasonSchema>

/** What a fixer that waits for a person recommends, for `closeReason`. */
export const closeAdviceSchema = z
  .object({
    reason: closeReasonSchema.exclude(["spam"]),
    why: z.string().describe("The session's own words. Untrusted."),
  })
  .nullable()
  .describe(
    "The fixer recommends closing the issue without a change. If the person agrees: close_issue with this reason, which ends the fix run too.",
  )
export type CloseAdvice = NonNullable<z.infer<typeof closeAdviceSchema>>

/** The ways a verdict may choose for a fix to land. */
export const deliverySchema = z.enum(["pr", "merge_dev"])
export type Delivery = z.infer<typeof deliverySchema>

const reads = z
  .array(
    z.object({
      repo: z.string().trim().min(3).max(201).describe('"owner/name".'),
      why: z.string().trim().max(300).optional().describe("What for."),
      changes: z
        .boolean()
        .optional()
        .describe(
          "The fix needs a change there too. It is still read only: that change gets an issue and a session of its own.",
        ),
    }),
  )
  .max(READS_MAX)
export type Reads = z.infer<typeof reads>

export const neededToolsSchema = z
  .array(
    z.object({
      tool: z.string().trim().min(3).max(265).describe('"server/tool".'),
      why: z.string().trim().max(300).optional().describe("What for."),
    }),
  )
  .max(TOOLS_MAX)
export type NeededTools = z.infer<typeof neededToolsSchema>

const fix = z.object({
  kind: z.literal("fix").describe("Queue a fix run."),
  repoId: z.string().min(1).describe("A repository with fixing on."),
  delivery: deliverySchema
    .optional()
    .describe(
      "How the fix lands. pr: a pull request a person merges. merge_dev: merged into the target branch once CI passes, only where the repository lets the rules choose. Left out: the recommendation's, else the repository's strategy.",
    ),
  reads: reads
    .optional()
    .describe(
      "Repositories its session also gets, to read only: ones that get_issue lists in readRepos, or any other the GitHub App can see. Only what the fix cannot do without. Think twice about a private one for a fix in a public repository. Left out: those the run that asked a question had, else none.",
    ),
  tools: neededToolsSchema
    .optional()
    .describe(
      "Tools that its session will need, where it may use any. It allows none: one that is not on the app's list is asked of a person, in the browser.",
    ),
})
const ask = z.object({
  kind: z.literal("ask").describe("Ask the reporter for more information."),
  question: z
    .string()
    .min(1)
    .max(2000)
    .describe("What the reporter is asked. Sent to them."),
})
const close = z.object({
  kind: z.literal("close").describe("Close the issue."),
  reason: closeReasonSchema.describe("Why. spam counts against the reporter."),
})
const duplicate = z.object({
  kind: z.literal("duplicate").describe("Close it and point to another issue."),
  duplicateOf: z
    .number()
    .int()
    .min(1)
    .max(2_147_483_647)
    .describe("The other issue's number."),
  sameScope: z
    .boolean()
    .optional()
    .describe(
      "Whether both issues request exactly the same change. Required for triage to choose a closed duplicate.",
    ),
  reopen: z
    .boolean()
    .optional()
    .describe(
      "Where the other issue is closed but not solved, or the problem is back: open it again, with a copy of this one's reports. Triage then looks at it.",
    ),
})
const hold = z.object({
  kind: z.literal("hold").describe("Leave open and look again next run."),
  waitsFor: z
    .number()
    .int()
    .min(1)
    .max(2_147_483_647)
    .optional()
    .describe(
      "The number of an unsolved issue, of any app in the organization, that has to be solved first. The issue then waits for that one instead of the next run, and is reviewed again by itself once it is solved or closed.",
    ),
})

export const decisionSchema = z.discriminatedUnion("kind", [
  fix,
  ask,
  close,
  duplicate,
  hold,
])
export type Decision = z.infer<typeof decisionSchema>

const reasoning = z
  .string()
  .max(4000)
  .describe("Why, in a sentence or two. May be empty for a person's verdict.")

export const verdictInputSchema = z.discriminatedUnion("kind", [
  fix.extend({ reasoning }),
  ask.extend({ reasoning }),
  close.extend({ reasoning }),
  duplicate.extend({ reasoning }),
  hold.extend({ reasoning }),
  z.object({
    kind: z
      .literal("human_review")
      .describe("Suggest a verdict and wait for a person."),
    recommended: decisionSchema.describe("The verdict suggested."),
    reasoning,
  }),
])
export type VerdictInput = z.infer<typeof verdictInputSchema>

export const VERDICT_KINDS = [
  "fix",
  "ask",
  "close",
  "duplicate",
  "human_review",
  "hold",
] as const
export type VerdictKindName = (typeof VERDICT_KINDS)[number]
