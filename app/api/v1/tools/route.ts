import { handleTools } from "@/lib/core/fix/tool-call"
import { problemResponse } from "@/lib/core/intake/api"
import { getDb } from "@/lib/db"

/** Where a session at work uses the connected PCP. */
export async function POST(request: Request): Promise<Response> {
  try {
    return await handleTools(getDb(), request)
  } catch (error) {
    console.error("[tools]", error instanceof Error ? error.name : "error")
    return problemResponse(500, "UNAVAILABLE", "Something failed. Try again.")
  }
}
