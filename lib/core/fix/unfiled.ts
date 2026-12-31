import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { Db } from "@/lib/db"
import type { FixerFinding, Prisma } from "@/lib/generated/prisma/client"
import { FINDING } from "@/lib/strings/findings"
import { WHY_HELD } from "@/lib/strings/why-you"

import { changeTarget } from "./companion"
import { reportText } from "./findings"

/**
 * A change that a fix needs in another repository and that stayed on its run.
 * A person reads all of it and files it, which closes an issue that has nothing
 * else left (`filed-wait.ts`), or closes the issue without it: then it is
 * dropped. One that was left behind without that choice is listed.
 */

/** What a merged fix still needs elsewhere, and nobody filed or dropped. */
export const NEEDED = {
  issueId: null,
  held: { not: null },
  droppedAt: null,
  repository: { not: null },
  // The fix does without it.
  aside: false,
  // A person had it go on without it.
  wait: false,
} satisfies Prisma.FixerFindingWhereInput

export type HeldChange = {
  findingId: string
  repository: string
  title: string
  /** All that would be filed. */
  text: string
  /** Why Kaido did not file it. */
  why: string
  /** What is in the way in that repository now. */
  reason: string | null
  /** It can be filed, with fixing turned on there first where that is off. */
  fileable: boolean
  enableRepoId: string | null
}

export async function heldChange(
  db: Db,
  finding: FixerFinding,
): Promise<HeldChange | null> {
  if (!finding.repository || !finding.held) return null
  const { repo, reason } = await changeTarget(
    db,
    finding.orgId,
    finding.repository,
  )
  return {
    findingId: finding.id,
    repository: repo?.fullName ?? finding.repository,
    title: finding.title,
    text: reportText(finding),
    why: WHY_HELD[finding.held],
    reason,
    fileable: repo !== null,
    enableRepoId: repo && !repo.fixingEnabled ? repo.id : null,
  }
}

/** Those of the issue's last fix, where that is merged. */
async function neededBy(db: Db, issueId: string): Promise<FixerFinding[]> {
  const run = await db.fixRun.findFirst({
    where: { issueId, reproduceOnly: false },
    orderBy: { number: "desc" },
  })
  return run?.state === "merged"
    ? db.fixerFinding.findMany({
        where: { ...NEEDED, fixRunId: run.id },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      })
    : []
}

/** The next one a person decides about. `more`: others come after it. */
export async function unfiledOf(
  db: Db,
  issueId: string,
): Promise<(HeldChange & { more: boolean }) | null> {
  const [first, ...others] = await neededBy(db, issueId)
  const change = first && (await heldChange(db, first))
  return change ? { ...change, more: others.length > 0 } : null
}

/** A person closes the issue without them. */
export async function dropUnfiled(
  db: Db,
  issueId: string,
  now: Date,
): Promise<void> {
  const ids = (await neededBy(db, issueId)).map(({ id }) => id)
  await db.fixerFinding.updateMany({
    where: { id: { in: ids } },
    data: { droppedAt: now },
  })
}

/** Of issues that are closed: nobody is asked about these any more. */
export const leftBehind = (orgId: string) =>
  ({
    ...NEEDED,
    orgId,
    fixRun: { state: "merged", issue: { status: "closed" } },
  }) satisfies Prisma.FixerFindingWhereInput

export async function dropFinding(
  db: Db,
  input: { orgId: string; findingId: string; now: Date },
): Promise<Result<{ dropped: true }>> {
  const { orgId, findingId: id, now } = input
  const { count } = await db.fixerFinding.updateMany({
    where: { ...leftBehind(orgId), id },
    data: { droppedAt: now },
  })
  if (count > 0) return ok({ dropped: true })
  const row = await db.fixerFinding.findFirst({ where: { id, orgId } })
  if (!row) return fail("NOT_FOUND", FINDING.noFinding)
  return row.droppedAt && !row.issueId
    ? ok({ dropped: true })
    : fail("CONFLICT", FINDING.notLeftBehind)
}
