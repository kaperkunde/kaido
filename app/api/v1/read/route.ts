import { handleRead } from "@/lib/core/fix/read-call"
import { problemResponse } from "@/lib/core/intake/api"
import { getDb } from "@/lib/db"

/** Where a fix session at work reads what Kaido itself knows. */
export async function POST(request: Request): Promise<Response> {
  try {
    return await handleRead(getDb(), request)
  } catch (error) {
    console.error("[read]", error instanceof Error ? error.name : "error")
    return problemResponse(500, "UNAVAILABLE", "Something failed. Try again.")
  }
}
