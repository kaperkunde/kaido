import { fail, ok, type Result } from "@kaperkunde/next-kit"

import { ingestReport } from "@/lib/core/intake/ingest"
import { cleanEmail } from "@/lib/core/portal/shared"
import type { Db } from "@/lib/db"
import { receivedCopy, trustErrors } from "@/lib/strings/trust"

/** What an admin files in Kaido, for themselves or for somebody else. */

type Filed = {
  orgId: string
  app: string
  text: string
  by: { userId: string; name: string }
  throughMcp: boolean
  /** It stays with the team: not on the forge, nor on the portal. */
  confidential?: boolean
  now: Date
}

const liveApp = async (db: Db, input: Filed) => {
  const app = await db.app.findUnique({
    where: { orgId_slug: { orgId: input.orgId, slug: input.app } },
  })
  return app && !app.archivedAt
    ? ok({ app })
    : fail("NOT_FOUND", trustErrors.noApp, { field: "app" })
}

/** The admin's own request: trusted, it gets the app's next review. */
export async function createRequest(
  db: Db,
  input: Filed,
): Promise<Result<{ number: number }>> {
  const found = await liveApp(db, input)
  if (!found.ok) return found
  const result = await ingestReport(db, {
    appId: found.app.id,
    channel: "admin",
    text: input.text,
    reporter: { externalId: `admin:${input.by.userId}` },
    admin: {
      id: input.by.userId,
      name: input.by.name,
      throughMcp: input.throughMcp,
    },
    confidential: input.confidential,
    now: input.now,
  })
  if (!result.ok) return result
  if (!result.issue) return fail("UNAVAILABLE", "The request was not stored.")
  return ok({ number: result.issue.number })
}

/**
 * Somebody else's report that reached an admin outside Kaido. The words are not
 * the admin's, so it is handled like any report; its sender gets the updates.
 */
export async function fileReceivedReport(
  db: Db,
  input: Filed & { email: string },
): Promise<Result<{ number: number; merged: boolean }>> {
  const email = cleanEmail(input.email)
  if (!email) {
    return fail("INVALID", trustErrors.badEmail, { field: "email" })
  }
  const found = await liveApp(db, input)
  if (!found.ok) return found
  const filedBy = receivedCopy.activity(input.by.name, input.throughMcp)
  const result = await ingestReport(db, {
    appId: found.app.id,
    channel: "admin",
    text: input.text,
    reporter: { email, emailConfirmed: true },
    filedBy,
    confidential: input.confidential,
    now: input.now,
  })
  if (!result.ok) return result
  if (!result.issue) return fail("UNAVAILABLE", "The report was not stored.")
  const merged = result.outcome === "merged"
  if (merged) {
    // A new issue says so by itself.
    await db.activityEntry.create({
      data: {
        issueId: result.issue.id,
        type: "status",
        authorId: input.by.userId,
        authorName: input.by.name,
        body: filedBy,
        createdAt: input.now,
      },
    })
  }
  return ok({ number: result.issue.number, merged })
}
