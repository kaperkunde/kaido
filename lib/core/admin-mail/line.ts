import { issueTitle, shortRepo } from "@/lib/core/issues/labels"
import { storedPulls } from "@/lib/core/pulls/snapshot"
import { paths } from "@/lib/core/urls"
import type { Db } from "@/lib/db"
import type { Prisma } from "@/lib/generated/prisma/client"
import { ADMIN_MAIL } from "@/lib/strings/admin-mail"

/** How a mail to admins names an issue or a pull request. */

export const NAMED = {
  number: true,
  title: true,
  confidential: true,
  app: { select: { name: true } },
  reports: {
    orderBy: { createdAt: "asc" },
    take: 1,
    select: { text: true },
  },
} satisfies Prisma.IssueSelect

type Named = Prisma.IssueGetPayload<{ select: typeof NAMED }>

/** A confidential one's title stays in Kaido: mail passes other servers. */
export function issueLine(issue: Named, detail?: string | null): string {
  const title = issue.confidential
    ? ADMIN_MAIL.confidential
    : issueTitle(issue.title, issue.reports[0]?.text)
  return `${issue.app.name} #${issue.number} ${title}${detail ? ` (${detail})` : ""}`
}

export const pullLine = (repo: string, number: number, title?: string) =>
  `${shortRepo(repo)} PR ${number}${title ? ` ${title}` : ""}`

/**
 * What a mail says in place of the line of a confidential issue's pull request,
 * by the path of its page. Before a run has the number, its branch tells whose
 * one is, whoever opened it.
 */
export async function confidentialPulls(
  db: Db,
  orgIds: string[],
): Promise<Map<string, string>> {
  const ofConfidential = { issue: { confidential: true } }
  const repos = await db.repo.findMany({
    where: { orgId: { in: orgIds }, fixRuns: { some: ofConfidential } },
    select: {
      id: true,
      fullName: true,
      pullRequestSnapshot: { select: { items: true } },
      fixRuns: {
        where: ofConfidential,
        select: { prNumber: true, branch: true },
      },
    },
  })
  return new Map(
    repos.flatMap(({ id, fullName, pullRequestSnapshot, fixRuns }) => {
      const branches = new Set(fixRuns.map(({ branch }) => branch))
      const numbers = [
        ...fixRuns.flatMap(({ prNumber }) => prNumber ?? []),
        ...storedPulls(pullRequestSnapshot?.items)
          .filter(({ ownBranch, head }) => ownBranch && branches.has(head))
          .map(({ number }) => number),
      ]
      return numbers.map(
        (number) =>
          [
            paths.pull(id, number),
            pullLine(fullName, number, ADMIN_MAIL.confidential),
          ] as const,
      )
    }),
  )
}
