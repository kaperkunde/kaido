import { logoResponse } from "@/lib/core/branding/logo"
import { getDb } from "@/lib/db"

export const dynamic = "force-dynamic"

/** The uploaded logo. */
export function GET(request: Request): Promise<Response> {
  return logoResponse(getDb(), {
    versioned: new URL(request.url).searchParams.has("v"),
  })
}
