import { issueTitle } from "@/lib/core/issues/labels"
import type { Prisma } from "@/lib/generated/prisma/client"
import { ADMIN_MAIL } from "@/lib/strings/admin-mail"

/** How a mail to admins names an issue. */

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
