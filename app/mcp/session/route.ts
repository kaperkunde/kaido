import { handleSessionMcp } from "@/lib/core/session-mcp"
import { getDb } from "@/lib/db"

export const dynamic = "force-dynamic"

/** Where a session that Kaido started says how it ends. */
const handle = (request: Request) => handleSessionMcp(getDb(), request)

export { handle as GET, handle as POST, handle as DELETE }
