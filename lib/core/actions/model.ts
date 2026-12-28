import { ok } from "@kaperkunde/next-kit"
import { z } from "zod"

import { defineAction, type AnyAction } from "@/lib/core/contracts/action"
import { modelStop } from "@/lib/core/model/state"
import { MODEL_PURPOSES, usageThisMonth } from "@/lib/core/model/usage"
import { llmConfig } from "@/lib/core/review/llm"
import type { Db } from "@/lib/db"
import { ModelTrouble } from "@/lib/generated/prisma/enums"
import { MODEL } from "@/lib/strings/model"

export const stoppedShape = z
  .object({
    reason: z.enum(ModelTrouble),
    status: z.number().int().nullable().describe("The HTTP status, if any."),
    message: z.string().describe("What is wrong and what to do."),
    since: z.string(),
    nextLookAt: z.string().describe("When Kaido looks again by itself."),
  })
  .nullable()
  .describe("Why AI reviews have stopped. Null: they have not.")

export async function stoppedView(db: Db) {
  const stop = llmConfig().enabled ? await modelStop(db) : null
  return (
    stop && {
      reason: stop.reason,
      status: stop.status,
      message: MODEL.trouble[stop.reason],
      since: stop.since.toISOString(),
      nextLookAt: stop.nextLookAt.toISOString(),
    }
  )
}

export const getModelUsage = defineAction({
  name: "get_model_usage",
  title: "Get the AI model's usage",
  description:
    "Use this when you need what the install's AI model was used for this month, or why it cannot be asked.",
  kind: "read",
  input: z.object({}),
  output: z.object({
    configured: z.boolean(),
    stopped: stoppedShape,
    month: z.string().describe("YYYY-MM, in UTC."),
    usage: z.array(
      z.object({
        purpose: z.enum(MODEL_PURPOSES),
        calls: z.number().int(),
        inputTokens: z.number().int(),
        outputTokens: z.number().int(),
      }),
    ),
  }),
  async run({ db, now }) {
    return ok({
      configured: llmConfig().enabled,
      stopped: await stoppedView(db),
      ...(await usageThisMonth(db, now)),
    })
  },
})

export const actions: AnyAction[] = [getModelUsage]
