import type { Db } from "@/lib/db"
import type { Prisma } from "@/lib/generated/prisma/client"

/** Open issues whose latest verdict holds them until another one is solved. */
export async function heldFor(
  db: Db,
  where: Prisma.IssueWhereInput,
): Promise<{ id: string; number: number; waitsForId: string }[]> {
  const rows = await db.issue.findMany({
    where: {
      AND: [
        where,
        {
          status: "open",
          verdicts: { some: { kind: "hold", waitsForId: { not: null } } },
        },
      ],
    },
    orderBy: [{ lastReportAt: "asc" }, { number: "asc" }],
    select: {
      id: true,
      number: true,
      verdicts: {
        where: { state: { not: "replaced" } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { waitsForId: true },
        take: 1,
      },
    },
  })
  return rows.flatMap(({ id, number, verdicts: [latest] }) =>
    latest?.waitsForId ? [{ id, number, waitsForId: latest.waitsForId }] : [],
  )
}
