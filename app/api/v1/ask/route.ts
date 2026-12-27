import { handleAsk } from "@/lib/core/fix/ask-call"
import { problemResponse } from "@/lib/core/intake/api"
import { getDb } from "@/lib/db"

/** Where a session at work asks a person. */
export async function POST(request: Request): Promise<Response> {
  try {
    return await handleAsk(getDb(), request)
  } catch (error) {
    console.error("[ask]", error instanceof Error ? error.name : "error")
    return problemResponse(500, "UNAVAILABLE", "Something failed. Try again.")
  }
}
