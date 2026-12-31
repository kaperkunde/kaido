import type { Db } from "@/lib/db"
import type { FixRun } from "@/lib/generated/prisma/client"

import { readStillOpen } from "./note"

/**
 * What a merged fix leaves of its issue. A merge closes the issue, unless the
 * session said in its note that a part is still open, or asked for a change in
 * another repository that nobody has as an issue. Then a person decides
 * (`review/try-again.ts`). These are a session's words: they keep an issue open
 * and start nothing.
 */
export type Rest = {
  /** In the session's words. */
  open: string | null
  /** A change that the fix needs elsewhere, and that stayed on the run. */
  change: { repository: string; title: string } | null
  /** All that stayed on the run. */
  unfiled: number
}

/** Null: it is solved, as far as its session said. */
export async function restOf(
  db: Db,
  run: Pick<FixRun, "id" | "state" | "mergeNote">,
): Promise<Rest | null> {
  if (run.state !== "merged") return null
  const held = await db.fixerFinding.findMany({
    where: { fixRunId: run.id, issueId: null, held: { not: null } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  })
  const open = readStillOpen(run.mergeNote)
  // Without the ones that belong there and the fix does without, and those a
  // person had it go on without.
  const needed = held.find(
    ({ repository, aside, wait }) => repository !== null && !aside && !wait,
  )
  if (!open && !needed) return null
  return {
    open,
    change: needed
      ? { repository: needed.repository!, title: needed.title }
      : null,
    unfiled: held.length,
  }
}

/**
 * What the issue's last merged fix left open, for the task of the next one. A
 * trusted run takes only what was written from reports that are still trusted.
 */
export async function leftBefore(
  db: Db,
  run: Pick<FixRun, "id" | "issueId" | "trustedPerson">,
  trustedReportIds: string[] | null,
): Promise<string | null> {
  const last = await db.fixRun.findFirst({
    where: {
      issueId: run.issueId,
      id: { not: run.id },
      reproduceOnly: false,
      state: "merged",
    },
    orderBy: { number: "desc" },
  })
  if (!last || !mayRead(run, last, trustedReportIds)) return null
  return readStillOpen(last.mergeNote)
}

/** Whether a run's task may have what an earlier one's session wrote. */
export const mayRead = (
  run: Pick<FixRun, "trustedPerson">,
  from: Pick<FixRun, "trustedPerson" | "trustedReportIds">,
  trustedReportIds: string[] | null,
): boolean =>
  run.trustedPerson === null ||
  (from.trustedPerson !== null &&
    from.trustedReportIds.every((id) => trustedReportIds?.includes(id)))
