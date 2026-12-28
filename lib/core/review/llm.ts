import {
  createRunModel,
  defineLlmConfig,
  type LlmConfig,
  type RunModel,
} from "@kaperkunde/ai"

import { modelError } from "@/lib/core/model/failure"
import { mayCall, modelFailed, modelWorked } from "@/lib/core/model/state"
import { countUsage, type ModelPurpose } from "@/lib/core/model/usage"
import { parseHeaders } from "@/lib/core/headers"
import type { Db } from "@/lib/db"
import { env } from "@/lib/env"

const ANTHROPIC_URL = "https://api.anthropic.com/v1"

/** The install's model, from KAIDO_LLM_*. `KAIDO_LLM_MODEL` may be a list. */
export function llmConfig(): LlmConfig {
  const config = env()
  return defineLlmConfig({
    baseURL:
      config.KAIDO_LLM_BASE_URL ??
      (config.KAIDO_LLM_PROVIDER === "anthropic" ? ANTHROPIC_URL : undefined),
    apiKey: config.KAIDO_LLM_API_KEY,
    provider: config.KAIDO_LLM_PROVIDER,
    models: config.KAIDO_LLM_MODEL,
  })
}

/**
 * Whether a tool may be marked strict: the model then cannot leave out a field
 * or make one up. Only Anthropic's own API is known to take it, and its client
 * leaves the mark out for a model without it. The answer is checked either way.
 */
export function strictTools(): boolean {
  const config = llmConfig()
  return config.provider === "anthropic" && config.baseURL === ANTHROPIC_URL
}

/** A fetch that adds the operator's headers to every request. */
function fetchWith(headers: Record<string, string>): typeof fetch {
  return (input, init) => {
    const all = new Headers(init?.headers)
    for (const [name, value] of Object.entries(headers)) all.set(name, value)
    return fetch(input, { ...init, headers: all })
  }
}

/** A bookkeeping write that fails must not lose the model's answer. */
const quietly = (work: Promise<void>) =>
  work.catch((error: unknown) =>
    console.error(
      "[model] could not be noted",
      error instanceof Error ? error.name : "error",
    ),
  )

/** What every call to the model says it is for. */
type Run = Omit<Parameters<RunModel<null>>[0], "purpose"> & {
  purpose: ModelPurpose
}
export type ReviewModel = (run: Run) => ReturnType<RunModel<null>>

/**
 * Asks the install's model. Throws a `ModelError` alone, counts what was used,
 * and keeps how the model does. Without budget it refuses by itself, unless
 * `evenWithoutBudget`: a person asks, who may just have raised it.
 */
export function reviewRunner(
  db: Db,
  config: LlmConfig,
  { evenWithoutBudget = false } = {},
): ReviewModel {
  const json = env().KAIDO_LLM_HEADERS
  const headers = json ? parseHeaders("KAIDO_LLM_HEADERS", json) : undefined
  // Neither the key nor a header's value may end up in a stored error.
  const secrets = [config.apiKey, ...Object.values(headers ?? {})].filter(
    (secret): secret is string => Boolean(secret),
  )
  const runModel = createRunModel<null>({
    backend: {
      source: "deployment",
      baseURL: config.baseURL,
      apiKey: config.apiKey,
      provider: config.provider,
      toolChoice: config.toolChoice,
      fetch: headers && fetchWith(headers),
    },
    redact: (text) =>
      secrets.reduce((out, secret) => out.replaceAll(secret, "[key]"), text),
    onUsage: (row) =>
      quietly(
        countUsage(db, row.purpose as ModelPurpose, row.requests, new Date()),
      ),
  })
  return async (run) => {
    if (!evenWithoutBudget) await mayCall(db, new Date())
    try {
      const result = await runModel(run)
      await quietly(modelWorked(db))
      return result
    } catch (thrown) {
      const error = modelError(thrown)
      await quietly(modelFailed(db, error, run.model, new Date()))
      throw error
    }
  }
}
