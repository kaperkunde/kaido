import { UNFINISHED_STATES } from "@/lib/core/fix/states"
import type { Db } from "@/lib/db"
import type { IssueStatus, Prisma } from "@/lib/generated/prisma/client"

/**
 * `status` as the tools have always given it. An issue whose pull request waits
 * for a person is stored as `fix_running`, as its run is not over, but there it
 * was and stays `open`. What an issue is at says `state` (`lib/core/state`).
 */

/** The `where` for issues that are stored as `fix_running` and said as `open`. */
export const WITH_PERSON = {
  status: "fix_running",
  fixRuns: {
    some: { reproduceOnly: false, state: "pr_for_human" },
    none: {
      reproduceOnly: false,
      state: { in: UNFINISHED_STATES.filter((one) => one !== "pr_for_human") },
    },
  },
} satisfies Prisma.IssueWhereInput

/** Gives the status to say for each of these issues. */
export async function oldStatus(
  db: Db,
  issueIds: string[],
): Promise<(issue: { id: string; status: IssueStatus }) => IssueStatus> {
  const rows = await db.issue.findMany({
    where: { id: { in: issueIds }, ...WITH_PERSON },
    select: { id: true },
  })
  const open = new Set(rows.map(({ id }) => id))
  return ({ id, status }) => (open.has(id) ? "open" : status)
}
