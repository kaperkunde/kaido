import { handleKey } from "@/lib/core/fix/run-key"
import { problemResponse } from "@/lib/core/intake/api"
import { getDb } from "@/lib/db"

/** Where a session at work gets the key of its run. */
export async function POST(request: Request): Promise<Response> {
  try {
    return await handleKey(getDb(), request)
  } catch (error) {
    console.error("[key]", error instanceof Error ? error.name : "error")
    return problemResponse(500, "UNAVAILABLE", "Something failed. Try again.")
  }
}
