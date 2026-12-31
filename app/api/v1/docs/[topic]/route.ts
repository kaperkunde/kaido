import { handleDocs } from "@/lib/core/fix/topics"
import { problemResponse } from "@/lib/core/intake/api"
import { getDb } from "@/lib/db"

/** The rules that a session looks up when it needs them. */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ topic: string }> },
): Promise<Response> {
  try {
    return await handleDocs(getDb(), request, (await params).topic)
  } catch (error) {
    console.error("[docs]", error instanceof Error ? error.name : "error")
    return problemResponse(500, "UNAVAILABLE", "Something failed. Try again.")
  }
}
