import {
  createRunModel,
  defineLlmConfig,
  type LlmConfig,
  type RunModel,
} from "@kaperkunde/ai"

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

export function reviewRunner(config: LlmConfig): RunModel<null> {
  return createRunModel<null>({
    backend: {
      source: "deployment",
      baseURL: config.baseURL,
      apiKey: config.apiKey,
      provider: config.provider,
      toolChoice: config.toolChoice,
    },
    redact: (text) =>
      config.apiKey ? text.replaceAll(config.apiKey, "[key]") : text,
  })
}
