import { buttonVariants } from "@kaperkunde/ui/button"

import { getDb } from "@/lib/db"
import { currentOrg, requireAdmin } from "@/lib/server/session"
import { forgeCopy, forgeNames } from "@/lib/strings/forge"

import { CreateIssueButton } from "./create-issue-button"

export type ForgeIssueLinkProps = { issueId: string }

/** The link to an issue's copy on the forge (screen 08b header). */
export async function ForgeIssueLink({ issueId }: ForgeIssueLinkProps) {
  const org = await currentOrg(await requireAdmin())
  if (!org) return null
  const issue = await getDb().issue.findFirst({
    where: { id: issueId, orgId: org.id },
    select: {
      number: true,
      forgeUrl: true,
      appUndecided: true,
      confidential: true,
      forgeRepo: { select: { connection: { select: { provider: true } } } },
      app: {
        select: {
          repos: {
            orderBy: [{ createdAt: "asc" }, { repoId: "asc" }],
            take: 1,
            select: {
              repo: { select: { connection: { select: { provider: true } } } },
            },
          },
        },
      },
    },
  })
  if (!issue) return null
  const target = issue.app.repos[0]?.repo.connection.provider
  const holder = issue.forgeRepo?.connection.provider ?? target
  // The address came from a forge: only ever link to a web page.
  if (issue.forgeUrl && /^https?:\/\//i.test(issue.forgeUrl)) {
    return (
      <a
        href={issue.forgeUrl}
        target="_blank"
        rel="noreferrer noopener"
        className={buttonVariants({
          variant: "outline",
          className: "min-h-11",
        })}
      >
        {forgeCopy.openIssue(holder ? forgeNames[holder] : "repository")}
      </a>
    )
  }
  return target && !issue.appUndecided && !issue.confidential ? (
    <CreateIssueButton number={issue.number} host={forgeNames[target]} />
  ) : null
}
