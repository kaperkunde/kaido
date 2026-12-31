import { issueTitle, shortRepo } from "@/lib/core/issues/labels"
import { callQuestions } from "@/lib/core/pcp/calls"
import { storedPulls } from "@/lib/core/pulls/snapshot"
import type { Reason } from "@/lib/core/state/types"
import { absolute, paths } from "@/lib/core/urls"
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

/** Numbers are per organization, and the reader may look at another one. */
export const linkIn = (org: string | null, path: string) =>
  absolute(org === null ? path : paths.openIn(org, path))

type Named = Prisma.IssueGetPayload<{ select: typeof NAMED }>

/** What the card asks where a fixer wants to use a tool, by issue. */
export const toolQuestions = (
  db: Db,
  states: ReadonlyMap<string, { reason: Reason }>,
) =>
  callQuestions(
    db,
    [...states].flatMap(([id, { reason }]) => (reason === "tool" ? [id] : [])),
  )

/** A confidential one's title stays in Kaido: mail passes other servers. */
export function issueLine(issue: Named, detail?: string | null): string {
  const title = issue.confidential
    ? ADMIN_MAIL.confidential
    : issueTitle(issue.title, issue.reports[0]?.text)
  return `${issue.app.name} #${issue.number} ${title}${detail ? ` (${detail})` : ""}`
}

export const pullLine = (repo: string, number: number, title?: string) =>
  `${shortRepo(repo)} PR ${number}${title ? ` ${title}` : ""}`

/** "Kaido issue 12", "kaido-12", "Kaido #12": in a title or a branch's name. */
const NAMES_ISSUE = /\bkaido[ _-]*(?:issue)?[ _-]*#?(\d+)(?!\.?\d)/gi
/** An issue at the forge, as its own pull requests name it. */
const NAMES_FORGE_ISSUE = /(?<![\w/])#(\d+)\b/g

const numbersIn = (text: string, pattern: RegExp) =>
  [...text.matchAll(pattern)].map((match) => Number(match[1]))

/**
 * What a mail says in place of the line of a confidential issue's pull request,
 * by the path of its page. Whose one is tells the run's number or branch, or
 * for one that a person made, that its title or branch names the issue.
 */
export async function confidentialPulls(
  db: Db,
  orgIds: string[],
): Promise<Map<string, string>> {
  const issues = await db.issue.findMany({
    where: { orgId: { in: orgIds }, confidential: true },
    select: {
      orgId: true,
      number: true,
      forgeRepoId: true,
      forgeNumber: true,
      reports: {
        where: { repoId: { not: null }, forgeRef: { startsWith: "issue:" } },
        select: { repoId: true, forgeRef: true },
      },
      fixRuns: { select: { repoId: true, prNumber: true, branch: true } },
    },
  })
  if (issues.length === 0) return new Map()
  const kaido = new Set(issues.map((one) => `${one.orgId} ${one.number}`))
  const atForge = new Set(
    issues.flatMap(({ forgeRepoId, forgeNumber, reports }) => [
      `${forgeRepoId} ${forgeNumber}`,
      ...reports.map((one) => `${one.repoId} ${one.forgeRef!.slice(6)}`),
    ]),
  )
  const runs = Map.groupBy(
    issues.flatMap(({ fixRuns }) => fixRuns),
    ({ repoId }) => repoId,
  )
  const repos = await db.repo.findMany({
    where: { orgId: { in: orgIds } },
    select: {
      id: true,
      orgId: true,
      fullName: true,
      pullRequestSnapshot: { select: { items: true } },
      // The snapshot has only those that are open.
      pullRuns: {
        where: {
          OR: [
            { title: { contains: "kaido", mode: "insensitive" } },
            { headRef: { contains: "kaido", mode: "insensitive" } },
            { title: { contains: "#" } },
          ],
        },
        select: { prNumber: true, title: true, headRef: true },
      },
    },
  })
  return new Map(
    repos.flatMap(({ id, orgId, fullName, pullRequestSnapshot, pullRuns }) => {
      const names = (title: string, branch: string) =>
        [title, branch].some((text) =>
          numbersIn(text, NAMES_ISSUE).some((n) => kaido.has(`${orgId} ${n}`)),
        ) ||
        numbersIn(title, NAMES_FORGE_ISSUE).some((n) =>
          atForge.has(`${id} ${n}`),
        )
      const fixRuns = runs.get(id) ?? []
      const branches = new Set(fixRuns.map(({ branch }) => branch))
      const numbers = [
        ...fixRuns.flatMap(({ prNumber }) => prNumber ?? []),
        ...storedPulls(pullRequestSnapshot?.items)
          .filter(
            ({ ownBranch, head, title }) =>
              (ownBranch && branches.has(head)) || names(title, head),
          )
          .map(({ number }) => number),
        ...pullRuns
          .filter(({ title, headRef }) => names(title, headRef))
          .map(({ prNumber }) => prNumber),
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
