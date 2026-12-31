import { handleLog } from "@/lib/core/fix/log-call"
import { problemResponse } from "@/lib/core/intake/api"
import { getDb } from "@/lib/db"

/** Where a session at work gets a log file that came with a report. */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    return await handleLog(getDb(), request, (await params).id)
  } catch (error) {
    console.error("[logs]", error instanceof Error ? error.name : "error")
    return problemResponse(500, "UNAVAILABLE", "Something failed. Try again.")
  }
}
