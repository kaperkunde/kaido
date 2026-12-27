import { problemResponse } from "@/lib/core/intake/api"
import { handleKeylessReport } from "@/lib/core/portal/api"
import { getDb } from "@/lib/db"

/** The inbound API for software that cannot hold a key. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string; app: string }> },
): Promise<Response> {
  try {
    return await handleKeylessReport(getDb(), request, await params)
  } catch (error) {
    console.error("[intake]", error instanceof Error ? error.name : "error")
    return problemResponse(
      500,
      "UNAVAILABLE",
      "Something failed. Send the report again.",
    )
  }
}
