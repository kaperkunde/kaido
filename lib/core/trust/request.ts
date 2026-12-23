import { fail, ok, type Result } from "@kaperkunde/next-kit"

import { ingestReport } from "@/lib/core/intake/ingest"
import type { Db } from "@/lib/db"
import { trustErrors } from "@/lib/strings/trust"

/** A request an admin files in Kaido: it gets the app's next review. */

export async function createRequest(
  db: Db,
  input: {
    orgId: string
    app: string
    text: string
    by: { userId: string; name: string }
    throughMcp: boolean
    now: Date
  },
): Promise<Result<{ number: number }>> {
  const app = await db.app.findUnique({
    where: { orgId_slug: { orgId: input.orgId, slug: input.app } },
  })
  if (!app || app.archivedAt) {
    return fail("NOT_FOUND", trustErrors.noApp, { field: "app" })
  }
  const result = await ingestReport(db, {
    appId: app.id,
    channel: "admin",
    text: input.text,
    reporter: { externalId: `admin:${input.by.userId}` },
    admin: {
      id: input.by.userId,
      name: input.by.name,
      throughMcp: input.throughMcp,
    },
    now: input.now,
  })
  if (!result.ok) return result
  if (!result.issue) return fail("UNAVAILABLE", "The request was not stored.")
  return ok({ number: result.issue.number })
}
