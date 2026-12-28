import { subscribe, unsubscribe } from "node:diagnostics_channel"
import type { ServerResponse } from "node:http"

import { createFakeLlm as create } from "@kaperkunde/ai/testing"

import { resetEnv } from "@/lib/env"

const REQUEST = "http.server.request.start"

/**
 * The fake model, with a connection for each request. The database of a test
 * works in this same thread: while it is busy, a connection that waits for the
 * next request is over its time, and that request would be lost with it.
 */
export async function createFakeLlm(
  ...options: Parameters<typeof create>
): ReturnType<typeof create> {
  const llm = await create(...options)
  const once = (message: unknown) => {
    const { response } = message as { response: ServerResponse }
    if (response.req.socket.localPort === llm.port) {
      response.setHeader("connection", "close")
    }
  }
  subscribe(REQUEST, once)
  return {
    ...llm,
    close: () => {
      unsubscribe(REQUEST, once)
      return llm.close()
    },
  }
}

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
