import { createFakeLlm } from "@kaperkunde/ai/testing"

import { resetEnv } from "@/lib/env"

export { createFakeLlm }

/** Points KAIDO_LLM_* at a fake model. Call the returned function to undo. */
export function useLlmEnv(baseURL: string, model = "fake-model"): () => void {
  const before = { ...process.env }
  process.env.KAIDO_LLM_PROVIDER = "openai-compatible"
  process.env.KAIDO_LLM_BASE_URL = baseURL
  process.env.KAIDO_LLM_API_KEY = "test-key"
  process.env.KAIDO_LLM_MODEL = model
  resetEnv()
  return () => {
    process.env = before
    resetEnv()
  }
}
