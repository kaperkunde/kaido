import type { Db } from "@/lib/db"

/**
 * The page of the session that worked on an issue last, where its provider has
 * one: of a fix run, or of a run on the pull request that such a run opened.
 * Not of its triage, which works on nothing.
 */
export async function sessionOfIssue(
  db: Db,
  issueId: string,
): Promise<string | null> {
  const fixes = await db.fixRun.findMany({
    where: { issueId },
    select: {
      repoId: true,
      prNumber: true,
      sessionUrl: true,
      startedAt: true,
    },
  })
  const pulls = fixes.flatMap(({ repoId, prNumber }) =>
    prNumber === null ? [] : [{ repoId, prNumber }],
  )
  const later =
    pulls.length > 0
      ? await db.pullRun.findMany({
          where: { OR: pulls, sessionUrl: { not: null } },
          orderBy: { startedAt: { sort: "desc", nulls: "last" } },
          take: 1,
          select: { sessionUrl: true, startedAt: true },
        })
      : []
  const [last] = [...fixes, ...later]
    .filter(({ sessionUrl }) => sessionUrl !== null)
    .toSorted(
      (a, b) => (b.startedAt?.getTime() ?? 0) - (a.startedAt?.getTime() ?? 0),
    )
  return last?.sessionUrl ?? null
}
