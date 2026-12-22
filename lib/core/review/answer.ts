import type { JSONSchema7 } from "ai"
import { z } from "zod"

import {
  closeReasonSchema,
  deliverySchema,
  verdictInputSchema,
  type VerdictInput,
} from "@/lib/core/contracts/verdict"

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
    required: ["kind", "reasoning", "title", "publicSummary"],
  }
}

const extras = z.object({
  title: z.string().trim().optional(),
  publicSummary: z.string().trim().optional(),
  syncToForge: z.boolean().optional(),
})

export type Answer = {
  decision: VerdictInput
  title?: string
  publicSummary?: string
  syncToForge: boolean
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
      .map(([key, entry]) => [key, withoutNulls(entry)]),
  )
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
  return {
    ok: true,
    answer: {
      decision: verdict.data,
      title: rest.data.title?.slice(0, 120) || undefined,
      publicSummary: rest.data.publicSummary?.slice(0, 500) || undefined,
      syncToForge: rest.data.syncToForge ?? false,
    },
  }
}
