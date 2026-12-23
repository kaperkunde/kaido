import { problemResponse } from "@/lib/core/intake/api"
import { handleOutage } from "@/lib/core/outages/api"
import { getDb } from "@/lib/db"

/** Uptime Kuma's webhook. */
export async function POST(request: Request): Promise<Response> {
  try {
    return await handleOutage(getDb(), request)
  } catch (error) {
    console.error("[outages]", error instanceof Error ? error.name : "error")
    return problemResponse(500, "UNAVAILABLE", "Something failed. Try again.")
  }
}
