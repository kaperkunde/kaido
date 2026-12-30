import type { Db } from "@/lib/db"
import type { FixRun, Prisma } from "@/lib/generated/prisma/client"
import { KEYLESS } from "@/lib/strings/fix"

/** Sent without a key, by nobody known so far. */
export const FROM_NOBODY = {
  keyless: true,
  confirmedAt: null,
} satisfies Prisma.ReportWhereInput

/** Whether a part of an issue was sent without a key, by nobody known. */
export const fromKeyless = async (db: Db, issueId: string): Promise<boolean> =>
  (await db.report.count({ where: { issueId, ...FROM_NOBODY } })) > 0

/**
 * The reports whose text a run's session does not get: without a key, from no
 * confirmed address, and newer than the last time a person decided on the run.
 * The AI issue reviewer's own fix never had one (review/execute.ts), so there
 * it is every one of them.
 */
export async function leftOutOf(
  db: Db,
  run: Pick<FixRun, "issueId" | "verdictId" | "reproduceOnly" | "createdAt">,
): Promise<Prisma.ReportWhereInput> {
  const verdict = run.verdictId
    ? await db.verdict.findUnique({ where: { id: run.verdictId } })
    : null
  // Only a person asks to reproduce alone, and that leaves no verdict.
  const agreedAt = run.reproduceOnly
    ? run.createdAt
    : verdict?.source === "human"
      ? verdict.createdAt
      : null
  return {
    issueId: run.issueId,
    pendingEmail: false,
    ...FROM_NOBODY,
    ...(agreedAt ? { createdAt: { gt: agreedAt } } : {}),
  }
}

/** Says on the issue what the session went without, once for a run. */
export async function noteLeftOut(
  db: Db,
  run: Pick<FixRun, "id" | "issueId" | "number">,
  count: number,
  now: Date,
): Promise<void> {
  if (count === 0) return
  const entry = {
    issueId: run.issueId,
    type: "fix_run" as const,
    fixRunId: run.id,
    body: KEYLESS.leftOut(run.number, count),
  }
  if ((await db.activityEntry.count({ where: entry })) > 0) return
  await db.activityEntry.create({ data: { ...entry, createdAt: now } })
}
