import type { JSONSchema7 } from "ai"

import { verdictToolSchema } from "./answer"
import { docsRules, type DocsCall } from "./docs"
import { reviewerBrief, SHORT_SESSION_BRIEF, type PromptLimits } from "./prompt"
import type { Looked } from "./run"

/**
 * What a session that judges an issue is told, and how its answer is read. Its
 * last message is all it can give. It gets a short brief and looks the rest up
 * (`docs.ts`). Where it cannot reach this install, it gets the same as the model
 * does over the API.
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

/** What a field takes, in few words. */
function takes(schema: JSONSchema7): string {
  if (schema.enum) return schema.enum.join(" | ")
  if (schema.type === "array") return `[${takes(schema.items as JSONSchema7)}]`
  if (schema.type !== "object" || !schema.properties) return String(schema.type)
  const { properties, required = [] } = schema
  return `{${Object.entries(properties)
    .map(
      ([name, field]) =>
        `${name}${required.includes(name) ? "" : "?"}: ${takes(field as JSONSchema7)}`,
    )
    .join(", ")}}`
}

/**
 * The verdict's schema as one line for each field, made from the same one that
 * the model gets. What the form of a card looks like is a topic.
 */
function fieldLines(looked: Looked): string[] {
  const { properties = {}, required = [] } = verdictToolSchema({
    repoIds: looked.repoIds,
    canChooseDelivery: looked.canChooseDelivery,
    readNames: looked.readNames,
    canSync: looked.canSync,
  })
  const { recommended, ask, repoId, reads, ...rest } = properties as Record<
    string,
    JSONSchema7
  >
  const line = (name: string, type: string, about = "") =>
    `- ${name}${required.includes(name) ? "" : "?"} (${type})${about && `: ${about}`}`
  return [
    ...Object.entries(rest).map(([name, field]) =>
      line(name, takes(field), field.description),
    ),
    ...(repoId
      ? [line("repoId", "string", `${repoId.description} As listed.`)]
      : []),
    ...(reads
      ? [
          line(
            "reads",
            "[{repo: string, why: string, changes?: boolean}]",
            `${reads.description} See the topic repositories.`,
          ),
        ]
      : []),
    line(
      "recommended",
      "object",
      `${recommended!.description} It has kind and the fields that this kind needs.`,
    ),
    line("ask", "object", `${ask!.description} See the topic human_review.`),
  ]
}

/** The rules and the form of an answer, without what is looked up. */
export const shortTold = (looked: Looked, docs: DocsCall): string =>
  [
    SHORT_SESSION_BRIEF,
    docsRules(looked, docs),
    [
      `How to answer: make your last message exactly ${MARK} and after it one JSON object, with nothing before or after it and no code block. Its fields, where ? means that it may be left out:`,
      ...fieldLines(looked),
    ].join("\n"),
  ].join("\n\n")

/**
 * Null: it does not fit into what the provider takes. `docs`: how it looks
 * things up. Without, all is in the task.
 */
export function triageTask(
  looked: Looked,
  maxLength: number,
  docs: DocsCall | null = null,
): string | null {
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
    const task = (
      docs
        ? [
            shortTold(looked, docs),
            looked.rules,
            looked.about({ ...limits, reads: false, names: limits.reads }),
          ]
        : [
            ...told(limits.reads),
            looked.rules,
            ...(instructions && looked.instructions
              ? [looked.instructions]
              : []),
            looked.about(limits),
          ]
    ).join("\n\n")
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
