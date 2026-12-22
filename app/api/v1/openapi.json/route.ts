import { openApiDocument } from "@/lib/core/intake/openapi"

export const dynamic = "force-dynamic"

/** The inbound API, described. */
export function GET(): Response {
  return Response.json(openApiDocument(), {
    headers: { "access-control-allow-origin": "*" },
  })
}
