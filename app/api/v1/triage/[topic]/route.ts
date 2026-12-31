import { problemResponse } from "@/lib/core/intake/api"
import { handleTriageDocs } from "@/lib/core/review/docs"
import { getDb } from "@/lib/db"

/** What a triage session looks up when its issue calls for it. */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ topic: string }> },
): Promise<Response> {
  try {
    return await handleTriageDocs(getDb(), request, (await params).topic)
  } catch (error) {
    console.error("[triage-docs]", error instanceof Error ? error.name : "")
    return problemResponse(500, "UNAVAILABLE", "Something failed. Try again.")
  }
}
