import type { JSONSchema7 } from "ai"

import { verdictToolSchema } from "./answer"
import { reviewerBrief, type PromptLimits } from "./prompt"
import type { Looked } from "./run"

/**
 * What a session that judges an issue is told, and how its answer is read. It
 * gets the same as the model does over the API, and has no key of Kaido: its
 * last message is all it can give.
 */

const MARK = "KAIDO-VERDICT:"

/** From all there is to what is just enough: the first that fits is used. */
const LIMITS: (PromptLimits & { instructions: boolean })[] = [
  { reports: 20, reportChars: 4000, otherChars: 400, noteChars: 8000 },
  { reports: 12, reportChars: 2000, otherChars: 300, noteChars: 4000 },
  { reports: 8, reportChars: 1200, otherChars: 200, noteChars: 2500 },
].map((limits) => ({
  ...limits,
  said: true,
  reads: true,
  instructions: true,
}))
LIMITS.push(
  {
    reports: 5,
    reportChars: 800,
    otherChars: 150,
    noteChars: 1500,
    said: false,
    reads: true,
    instructions: true,
  },
  {
    reports: 4,
    reportChars: 500,
    otherChars: 100,
    noteChars: 1000,
    said: false,
    reads: true,
    instructions: false,
  },
  // What is said of the other repositories is the longest part by far.
  {
    reports: 4,
    reportChars: 1200,
    otherChars: 150,
    noteChars: 1500,
    said: false,
    reads: false,
    instructions: false,
  },
  {
    reports: 3,
    reportChars: 500,
    otherChars: 60,
    noteChars: 500,
    said: false,
    reads: false,
    instructions: false,
  },
)

/** The verdict's schema without saying each field twice. */
function shortSchema(looked: Looked, reads: boolean): JSONSchema7 {
  const schema = verdictToolSchema({
    // Those of `moves` are not named without the list.
    repoIds: reads ? looked.repoIds : looked.repos.map(({ id }) => id),
    canChooseDelivery: looked.canChooseDelivery,
    readNames: reads ? looked.readNames : [],
    canSync: looked.canSync,
  })
  const recommended = schema.properties!.recommended as JSONSchema7
  return {
    ...schema,
    properties: {
      ...schema.properties,
      recommended: {
        type: "object",
        description:
          "For human_review: the verdict you suggest, with the fields above that its kind needs.",
        properties: { kind: recommended.properties!.kind! },
        required: ["kind"],
      },
    },
  }
}

/** Null: it does not fit into what the provider takes. */
export function triageTask(looked: Looked, maxLength: number): string | null {
  const told = (reads: boolean) => [
    reviewerBrief(
      looked.canChooseDelivery,
      reads && looked.readNames.length > 0,
      false,
      true,
    ),
    [
      `How to answer: where a rule above speaks of a field, it is one of this JSON object. Make your last message exactly ${MARK} and after it that object, with nothing before or after it and no code block. It has to fit this schema:`,
      JSON.stringify(shortSchema(looked, reads)),
    ].join("\n"),
  ]
  for (const { instructions, ...limits } of LIMITS) {
    const task = [
      ...told(limits.reads),
      looked.rules,
      ...(instructions && looked.instructions ? [looked.instructions] : []),
      looked.about(limits),
    ].join("\n\n")
    if (task.length <= maxLength) return task
  }
  return null
}

/** To a session whose answer could not be used. */
export const askAgain = (problem: string) =>
  `Your last answer could not be used: ${problem}. Nobody else answers here. Make your last message exactly ${MARK} and after it the JSON object, as your task says.`

/**
 * The object in a session's last message, unread. Null: there is none, or it is
 * not whole. The mark counts at the start of a line only: inside the object no
 * line can start with it, and the last one is the session's own.
 */
export function saidVerdict(
  text: string | undefined,
): { given: unknown } | null {
  const at = [...(text ?? "").matchAll(/^[ \t`*]*KAIDO-VERDICT:/gm)].at(-1)
  if (!at) return null
  const rest = text!.slice(at.index + at[0].length)
  const [from, to] = [rest.indexOf("{"), rest.lastIndexOf("}")]
  if (from < 0 || to < from) return null
  try {
    return { given: JSON.parse(rest.slice(from, to + 1)) as unknown }
  } catch {
    return null
  }
}
