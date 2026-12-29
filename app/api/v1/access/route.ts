import { handleAccess } from "@/lib/core/fix/access-call"
import { problemResponse } from "@/lib/core/intake/api"
import { getDb } from "@/lib/db"

/** Where a fix session at work asks for a repository or a tool it lacks. */
export async function POST(request: Request): Promise<Response> {
  try {
    return await handleAccess(getDb(), request)
  } catch (error) {
    console.error("[access]", error instanceof Error ? error.name : "error")
    return problemResponse(500, "UNAVAILABLE", "Something failed. Try again.")
  }
}
