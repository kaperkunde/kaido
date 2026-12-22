import { handleReport, problemResponse } from "@/lib/core/intake/api"
import { getDb } from "@/lib/db"

/** The inbound API. */
export async function POST(request: Request): Promise<Response> {
  try {
    return await handleReport(getDb(), request)
  } catch (error) {
    console.error("[intake]", error instanceof Error ? error.name : "error")
    return problemResponse(
      500,
      "UNAVAILABLE",
      "Something failed. Send the report again.",
    )
  }
}
