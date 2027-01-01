import type { Db } from "@/lib/db"
import type { Prisma, Verdict } from "@/lib/generated/prisma/client"

/** What a hold waits for: an issue, a pull request or nothing. */
export const HELD_BY = {
  createdAt: true,
  waitsForId: true,
  waitsForPull: true,
  waitsForRepoId: true,
  pullEnded: true,
} as const
export type HeldBy = Pick<Verdict, keyof typeof HELD_BY>

/** Kaido ends such a hold by itself. */
export const waitsForAny = (by: HeldBy): boolean =>
  by.waitsForId !== null || by.waitsForPull !== null

export const HELD_FOR_ANY = {
  kind: "hold",
  OR: [{ waitsForId: { not: null } }, { waitsForPull: { not: null } }],
} satisfies Prisma.VerdictWhereInput

export type Held = {
  id: string
  number: number
  by: HeldBy & Pick<Verdict, "id" | "pullLookedAt">
}

/** Open issues whose latest verdict holds them until something else is done. */
export async function heldFor(
  db: Db,
  where: Prisma.IssueWhereInput,
): Promise<Held[]> {
  const rows = await db.issue.findMany({
    where: {
      AND: [where, { status: "open", verdicts: { some: HELD_FOR_ANY } }],
    },
    orderBy: [{ lastReportAt: "asc" }, { number: "asc" }],
    select: {
      id: true,
      number: true,
      verdicts: {
        where: { state: { not: "replaced" } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { id: true, pullLookedAt: true, ...HELD_BY },
        take: 1,
      },
    },
  })
  return rows.flatMap(({ id, number, verdicts: [latest] }) =>
    latest && waitsForAny(latest) ? [{ id, number, by: latest }] : [],
  )
}

/** The open issues whose fix a pull request is. */
export async function fixedBy(
  db: Db,
  { repoId, number }: { repoId: string; number: number },
): Promise<string[]> {
  const runs = await db.fixRun.findMany({
    where: {
      repoId,
      prNumber: number,
      reproduceOnly: false,
      issue: { status: { not: "closed" } },
    },
    distinct: ["issueId"],
    select: { issueId: true },
  })
  return runs.map(({ issueId }) => issueId)
}
