import { handleMcp } from "@/lib/core/mcp"
import { createMcpDoor } from "@/lib/core/mcp-auth"
import { getDb } from "@/lib/db"
import { getAuth } from "@/lib/server/auth"

export const dynamic = "force-dynamic"

async function handle(request: Request): Promise<Response> {
  const admitted = await createMcpDoor(getDb(), getAuth()).admitWeb(request)
  if ("response" in admitted) return admitted.response
  return handleMcp(request, admitted.caller)
}

export { handle as GET, handle as POST, handle as DELETE }
