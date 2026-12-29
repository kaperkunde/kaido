import type { Db } from "@/lib/db"
import type { Prisma } from "@/lib/generated/prisma/client"

/**
 * Puts a question to a person: the verdict that waits, in place of any other,
 * and the issue's status that says so. Together, as either alone would leave an
 * issue that waits for an answer nobody can see. With the issue's lock. Null:
 * the issue is closed, and nothing is asked.
 */
export async function putQuestion(
  db: Db,
  issueId: string,
  question: Omit<
    Prisma.VerdictUncheckedCreateInput,
    "issueId" | "source" | "kind" | "state"
  >,
): Promise<string | null> {
  return db.$transaction(async (tx) => {
    const { count } = await tx.issue.updateMany({
      where: { id: issueId, status: { not: "closed" } },
      data: { status: "waiting_review" },
    })
    if (count === 0) return null
    await tx.verdict.updateMany({
      where: { issueId, state: "awaiting_review" },
      data: { state: "replaced" },
    })
    const { id } = await tx.verdict.create({
      data: {
        ...question,
        issueId,
        source: "ai",
        kind: "human_review",
        state: "awaiting_review",
      },
      select: { id: true },
    })
    return id
  })
}
