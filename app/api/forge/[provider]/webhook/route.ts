import { checkRateLimit } from "@kaperkunde/security"

import { handleForgeWebhook } from "@/lib/core/forge/webhook"
import { readStaleSoon } from "@/lib/core/pulls/read"
import { kickJobs } from "@/lib/core/runner"
import { getDb } from "@/lib/db"
import { clientIp } from "@/lib/server/request"

/** Webhooks from a forge. The signature is the only authentication. */

const BODY_MAX = 5 * 1024 * 1024
const LIMIT = { max: 600, windowMs: 60_000 }

/** The body as text, or null once it passes the cap. */
async function readBody(request: Request): Promise<string | null> {
  const chunks: Uint8Array[] = []
  let size = 0
  const reader = request.body?.getReader()
  while (reader) {
    const { done, value: chunk } = await reader.read()
    if (done) break
    size += chunk.byteLength
    if (size > BODY_MAX) {
      await reader.cancel()
      return null
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString("utf8")
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ provider: string }> },
): Promise<Response> {
  const { provider } = await params
  if (provider !== "github" && provider !== "forgejo") {
    return new Response(null, { status: 404 })
  }
  const ip = await clientIp(request.headers)
  if (!checkRateLimit(`forge:webhook:${ip}`, LIMIT).allowed) {
    return new Response(null, { status: 429 })
  }
  const rawBody = await readBody(request)
  if (rawBody === null) return new Response(null, { status: 413 })
  const { status } = await handleForgeWebhook(getDb(), {
    provider,
    headers: request.headers,
    rawBody,
    connectionId: new URL(request.url).searchParams.get("connection"),
  })
  // What the delivery left for a job starts now, not at the next minute.
  if (status < 300) {
    kickJobs(getDb())
    void readStaleSoon(getDb())
  }
  return new Response(null, { status })
}
