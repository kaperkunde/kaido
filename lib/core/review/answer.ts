import { fittingWords, wordProblems } from "@/lib/core/cards/words"
import type { JSONSchema7 } from "ai"
import { z } from "zod"

import type { Ask, AskAction } from "@/lib/core/contracts/ask"
import { READS_MAX, TOOLS_MAX } from "@/lib/core/contracts/reads"
import type { Triage } from "@/lib/core/contracts/seams"
import {
  closeReasonSchema,
  deliverySchema,
  verdictInputSchema,
  type Decision,
  type VerdictInput,
} from "@/lib/core/contracts/verdict"
import { askJsonSchema, readForm } from "@/lib/core/fix/ask"
import { upTo } from "@/lib/core/fix/cut"
import { TOOL_NAME } from "@/lib/core/pcp/client"
import { IssueKind, Severity } from "@/lib/generated/prisma/enums"

import { actionOf } from "./card"

const ISSUE_KINDS = Object.values(IssueKind) as [IssueKind, ...IssueKind[]]
const SEVERITIES = Object.values(Severity) as [Severity, ...Severity[]]

/** What the reviewer may put on a card. */
const ASKS: AskAction[] = [
  "fix",
  "comment",
  "hold",
  "close_fixed",
  "close_wont_fix",
  "close_not_a_bug",
  "close_spam",
  "ask_reporter",
  "duplicate",
]

/** Without a repository to fix there is no fixer to send or tell anything. */
export const asksFor = (canFix: boolean) =>
  ASKS.filter((action) => canFix || (action !== "fix" && action !== "comment"))

/** The verdict tool: its schema for this issue, and the reading of its answer. */

export const VERDICT_TOOL = "submit_verdict"

/**
 * One flat object, since a tool's input may not be a union at the top. `fix` is
 * only there when a repository has fixing on.
 */
export function verdictToolSchema(input: {
  repoIds: string[]
  /** Some repository offered lets the rules choose how a fix lands. */
  canChooseDelivery?: boolean
  /** The repositories a fix may also be given to read. */
  readNames?: string[]
  /** It can look up the tools a fix may use. */
  canUseTools?: boolean
  canSync: boolean
}): JSONSchema7 {
  const decisions = [
    ...(input.repoIds.length > 0 ? ["fix"] : []),
    "ask",
    "close",
    "duplicate",
    "hold",
  ]
  const fields: Record<string, JSONSchema7> = {
    ...(input.repoIds.length > 0
      ? {
          repoId: {
            type: "string",
            enum: input.repoIds,
            description: "For fix: the repository.",
          },
        }
      : {}),
    ...(input.canChooseDelivery
      ? {
          delivery: {
            type: "string" as const,
            enum: [...deliverySchema.options],
            description:
              "For fix: only when the rules say how it lands. Otherwise leave out.",
          },
        }
      : {}),
    ...(input.repoIds.length > 0 && input.readNames?.length
      ? {
          reads: {
            type: "array" as const,
            maxItems: READS_MAX,
            description:
              "For fix: other repositories it cannot do without. Usually leave out.",
            items: {
              type: "object" as const,
              properties: {
                repo: { type: "string" as const, enum: input.readNames },
                why: {
                  type: "string" as const,
                  description: "What it needs there, in one sentence.",
                },
                changes: {
                  type: "boolean" as const,
                  description:
                    "True only when that repository has to change too. Otherwise leave out.",
                },
              },
              required: ["repo", "why"],
            },
          },
        }
      : {}),
    ...(input.repoIds.length > 0 && input.canUseTools
      ? {
          tools: {
            type: "array" as const,
            maxItems: TOOLS_MAX,
            description:
              "For fix: tools it cannot do without, from search_tools. Usually leave out.",
            items: {
              type: "object" as const,
              properties: {
                tool: {
                  type: "string" as const,
                  description: "server/tool.",
                },
                why: {
                  type: "string" as const,
                  description: "What it needs it for, in one sentence.",
                },
              },
              required: ["tool", "why"],
            },
          },
        }
      : {}),
    question: { type: "string", description: "For ask: what to ask." },
    reason: {
      type: "string",
      enum: [...closeReasonSchema.options],
      description: "For close: why.",
    },
    duplicateOf: {
      type: "integer",
      description: "For duplicate: the other issue's number.",
    },
    reopen: {
      type: "boolean",
      description:
        "For duplicate of a closed issue that asks for exactly the same change and is not done: true opens that one again. Otherwise leave out.",
    },
    waitsFor: {
      type: "integer",
      description:
        "For hold: the number of the listed issue that has to be solved first. Otherwise leave out.",
    },
    waitsForPull: {
      type: "object",
      description:
        "For hold, in place of waitsFor: the listed pull request that has to be merged first. Otherwise leave out.",
      properties: {
        repo: { type: "string", description: "owner/name, as listed." },
        number: { type: "integer" },
      },
      required: ["repo", "number"],
    },
  }
  return {
    type: "object",
    properties: {
      kind: { type: "string", enum: [...decisions, "human_review"] },
      ...fields,
      recommended: {
        type: "object",
        description: "For human_review: the verdict you suggest.",
        properties: {
          kind: { type: "string", enum: decisions },
          ...fields,
        },
        required: ["kind"],
      },
      ask: {
        ...askJsonSchema(asksFor(input.repoIds.length > 0)),
        description:
          "For human_review: what the person sees. Its recommended is the verdict you suggest.",
      },
      issueKind: {
        type: "string",
        enum: [...ISSUE_KINDS],
        description: "What kind of issue this is.",
      },
      severity: {
        type: "string",
        enum: [...SEVERITIES],
        description: "For a bug only: how bad. Otherwise leave out.",
      },
      testable: {
        type: "boolean",
        description:
          "For a bug only: whether a failing automated test can prove it.",
      },
      reasoning: { type: "string", description: "Why, for the team." },
      title: { type: "string", description: "A short title." },
      publicSummary: {
        type: "string",
        description: "For the public status page.",
      },
      ...(input.canSync
        ? {
            syncToForge: {
              type: "boolean" as const,
              description: "Also create this issue on the forge.",
            },
          }
        : {}),
    },
    required: ["kind", "reasoning", "title", "publicSummary", "issueKind"],
  }
}

const extras = z.object({
  title: z.string().trim().optional(),
  publicSummary: z.string().trim().optional(),
  syncToForge: z.boolean().optional(),
  // A rating that is missing or not one of these is none: never a reason to
  // throw the verdict away.
  issueKind: z.enum(ISSUE_KINDS).optional().catch(undefined),
  severity: z.enum(SEVERITIES).optional().catch(undefined),
  testable: z.boolean().optional().catch(undefined),
})

export type Answer = {
  decision: VerdictInput
  /** With human_review: what the person is asked. */
  ask: Ask | null
  /** What is wrong with that. The verdict itself still stands. */
  askProblem: string | null
  title?: string
  publicSummary?: string
  syncToForge: boolean
  triage: Triage
}

/**
 * What can be read of `reads` or `tools`: a bad entry never costs the verdict.
 */
function readable(value: unknown, name: "repo" | "tool", max: number) {
  if (!Array.isArray(value)) return []
  return value
    .flatMap((given: unknown) => {
      const entry = (given ?? {}) as Record<string, unknown>
      const { [name]: named, why } = entry
      if (typeof named !== "string") return []
      if (name === "tool" && !TOOL_NAME.test(named)) return []
      const said = typeof why === "string" ? upTo(why.trim(), 300) : ""
      return [
        {
          [name]: named,
          ...(said ? { why: said } : {}),
          ...(name === "repo" && entry.changes === true
            ? { changes: true }
            : {}),
        },
      ]
    })
    .slice(0, max)
}

/** Models send null for what they leave out. */
function withoutNulls(value: unknown): unknown {
  if (Array.isArray(value)) return value
  if (typeof value !== "object" || value === null) return value
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, entry]) => entry !== null)
      // A delivery that is not one of the two is none at all.
      .filter(
        ([key, entry]) =>
          key !== "delivery" || deliverySchema.safeParse(entry).success,
      )
      .map(([key, entry]) => [
        key,
        key === "reads"
          ? readable(entry, "repo", READS_MAX)
          : key === "tools"
            ? readable(entry, "tool", TOOLS_MAX)
            : withoutNulls(entry),
      ]),
  )
}

function readCard(given: unknown, recommended: Decision) {
  const { ask, problems } = readForm(given, ASKS)
  if (!ask) return { ask, askProblem: `ask: ${problems.join("; ")}` }
  const wrong = wordProblems(ask)
  if (wrong.length > 0) {
    // Its question may still do. What else is missing Kaido says itself.
    const { summary, question } = fittingWords(ask)
    return {
      ask:
        summary && question && ask.recommended.action === actionOf(recommended)
          ? { summary, question, recommended: ask.recommended, options: [] }
          : null,
      askProblem: `ask: ${wrong.join("; ")}`,
    }
  }
  const action = actionOf(recommended)
  return ask.recommended.action === action
    ? {
        // Those two say nothing without the issue or the question they need.
        ask: {
          ...ask,
          options: ask.options.filter(
            (option) =>
              option.action !== "ask_reporter" && option.action !== "duplicate",
          ),
        },
        askProblem: null,
      }
    : {
        ask: null,
        askProblem: `ask.recommended.action: must be ${action}, the verdict you suggest`,
      }
}

export function readAnswer(
  input: unknown,
): { ok: true; answer: Answer } | { ok: false; problem: string } {
  const cleaned = withoutNulls(input)
  const verdict = verdictInputSchema.safeParse(cleaned)
  const rest = extras.safeParse(cleaned)
  if (!verdict.success || !rest.success) {
    const issue = (verdict.error ?? rest.error)?.issues[0]
    return {
      ok: false,
      problem: `${issue?.path.join(".") || "the answer"}: ${issue?.message ?? "not valid"}`,
    }
  }
  const card =
    verdict.data.kind === "human_review"
      ? readCard((cleaned as { ask?: unknown }).ask, verdict.data.recommended)
      : { ask: null, askProblem: null }
  return {
    ok: true,
    answer: {
      decision: verdict.data,
      ...card,
      title: upTo(rest.data.title ?? "", 120) || undefined,
      publicSummary: upTo(rest.data.publicSummary ?? "", 500) || undefined,
      syncToForge: rest.data.syncToForge ?? false,
      triage: {
        kind: rest.data.issueKind ?? null,
        severity:
          rest.data.issueKind === "bug" ? (rest.data.severity ?? null) : null,
        testable: rest.data.issueKind === "bug" && rest.data.testable === true,
      },
    },
  }
}
