import { fail, ok, type Result } from "@kaperkunde/next-kit"

import { leadsTo, standingOf } from "@/lib/core/fix/findings"
import type { Db } from "@/lib/db"
import type { Issue } from "@/lib/generated/prisma/client"
import { HOLD } from "@/lib/strings/review"

/**
 * A hold that waits for another issue. The reviewer leaves the issue alone
 * until that one is solved and live, or closed otherwise, and then looks at it
 * at once (`select.ts`, `tick.ts`). What may be waited for and when a wait is
 * over are the same question, so no wait can end the moment it begins.
 */

/** The issue that is still to be solved, or null when nothing is left to wait for. */
export async function stillWaits(
  db: Db,
  issueId: string,
  waitsForId: string,
): Promise<Issue | null> {
  const found = await standingOf(db, waitsForId)
  if (found?.standing !== "waiting") return null
  const { issue } = found
  // Nobody works on an archived app's issues.
  const archived = await db.app.count({
    where: { id: issue.appId, archivedAt: { not: null } },
  })
  // Itself, or one that waits for it: that would never end.
  if (archived > 0 || (await leadsTo(db, issue.id, issueId))) return null
  return issue
}

/** The issue a hold names by its number, if it may wait for it. */
export async function holdTarget(
  db: Db,
  issue: Pick<Issue, "id" | "orgId" | "mainBranch">,
  number: number,
): Promise<Result<{ target: Issue }>> {
  const no = (message: string) =>
    fail("INVALID", message, { field: "waitsFor" })
  // Kaido closes it by itself, and the reviewer does not look at it.
  if (issue.mainBranch) return no(HOLD.mainBranch)
  const named = await db.issue.findUnique({
    where: { orgId_number: { orgId: issue.orgId, number } },
    select: { id: true },
  })
  if (!named) return no(HOLD.unknown(number))
  const target = await stillWaits(db, issue.id, named.id)
  return target ? ok({ target }) : no(HOLD.nothingToWaitFor(number))
}
