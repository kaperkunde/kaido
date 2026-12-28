import { llmConfigProblem, modelFor } from "@kaperkunde/ai"

import { llmConfig, reviewRunner } from "@/lib/core/review/llm"
import type { Db } from "@/lib/db"

import { safeWords } from "./failure"
import { claimLook, modelStop } from "./state"

const TIMEOUT_MS = 60_000

/**
 * While the model counts as stopped: once an hour one small call. Where it
 * works, the reviewer goes on with what waits (lib/core/review/tick.ts).
 */
export async function lookAtModel(db: Db, now: Date): Promise<string> {
  const config = llmConfig()
  if (!config.enabled || llmConfigProblem(config)) return "off"
  const stop = await modelStop(db)
  if (!stop) return "idle"
  if (!(await claimLook(db, now))) return "waits"
  try {
    await reviewRunner(db, config, { evenWithoutBudget: true })({
      context: null,
      purpose: "check",
      model: modelFor(stop.model, config),
      instructions: "Answer with OK.",
      messages: [{ role: "user", content: "OK?" }],
      tools: {},
      // The default asks for a tool call, and there is no tool here.
      toolChoice: "auto",
      maxOutputTokens: 64,
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(TIMEOUT_MS),
    })
    return "works again"
  } catch (error) {
    console.error(`[model] still stopped: ${safeWords(error)}`)
    return "still stopped"
  }
}

/** Once a minute, in the background: the other areas do not wait for it. */
export async function tick(db: Db, now: Date): Promise<string> {
  void lookAtModel(db, now).catch((error) =>
    console.error(`[model] the look failed: ${safeWords(error)}`),
  )
  return "started"
}
