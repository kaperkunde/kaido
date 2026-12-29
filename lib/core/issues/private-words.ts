import { hashToken } from "@/lib/core/security/tokens"
import type { Db } from "@/lib/db"
import type { Channel } from "@/lib/generated/prisma/enums"

/**
 * Whether what an issue holds was written where others cannot read it. A
 * repository that is not known to be public counts as private, and one that is
 * not known to be private as public.
 */

type From = {
  channel: Channel
  repoId: string | null
  repo: { private: boolean | null } | null
}

/** Not on the forge at all, or in another repository than the one it goes to. */
export const isHidden = (report: From, repoId: string) =>
  report.channel !== "forge" || isElsewhere(report, repoId)

const isElsewhere = ({ channel, repoId, repo }: From, to: string) =>
  channel === "forge" && repoId !== to && repo?.private !== false

const FROM = {
  channel: true,
  repoId: true,
  repo: { select: { private: true } },
} as const

/** What an issue filed for a move is kept by: it names the one it came from. */
export const moveKey = (issueId: string, appId: string) =>
  `move:${issueId}:${appId}`

/**
 * The issues whose words these may repeat: themselves, those closed as the
 * same, and the one they were filed for when the work moved (`move.ts`).
 */
export async function sharesWordsWith(
  db: Db,
  ids: string[],
): Promise<string[]> {
  // The one it came from waits for it.
  const [waits, filed] = await Promise.all([
    db.verdict.findMany({
      where: { waitsForId: { in: ids } },
      distinct: ["issueId"],
      select: { issueId: true },
    }),
    db.report.findMany({
      where: { issueId: { in: ids }, sendKeyHash: { not: null } },
      select: { appId: true, sendKeyHash: true },
    }),
  ])
  const from = waits
    .map(({ issueId }) => issueId)
    .filter((id) =>
      filed.some(
        ({ appId, sendKeyHash }) =>
          sendKeyHash === hashToken(moveKey(id, appId)),
      ),
    )
  const same = await db.issue.findMany({
    where: { duplicateOfId: { in: [...ids, ...from] } },
    select: { id: true },
  })
  return [...new Set([...ids, ...from, ...same.map(({ id }) => id)])]
}

/** Whether it came, or was moved here, from a private repository. */
export async function fromPrivateRepo(
  db: Db,
  issueId: string,
  /** Where its words would go. */
  repoId: string,
): Promise<boolean> {
  const reports = await db.report.findMany({
    where: {
      channel: "forge",
      issueId: { in: await sharesWordsWith(db, [issueId]) },
    },
    select: FROM,
  })
  return reports.some((report) => isElsewhere(report, repoId))
}

/** Whether these reports were written out of sight of who reads the repository. */
export async function hiddenFrom(
  db: Db,
  reportIds: string[],
  repo: { id: string; private: boolean | null },
): Promise<boolean> {
  if (repo.private === true) return false
  const reports = await db.report.findMany({
    where: { id: { in: reportIds } },
    select: FROM,
  })
  return reports.some((report) => isHidden(report, repo.id))
}

/**
 * Whether work that moves to this repository leaves a private one, for one that
 * may be public.
 */
export async function leavesPrivate(
  db: Db,
  issue: { id: string; appId: string; forgeRepoId: string | null },
  to: { id: string; private: boolean | null },
): Promise<boolean> {
  if (to.private === true) return false
  if (await fromPrivateRepo(db, issue.id, to.id)) return true
  const copy = issue.forgeRepoId
    ? await db.repo.findUnique({
        where: { id: issue.forgeRepoId },
        select: { id: true, private: true },
      })
    : null
  if (copy && copy.id !== to.id && copy.private !== false) return true
  const own = await db.appRepo.count({
    where: { appId: issue.appId, repo: { private: true } },
  })
  return own > 0
}
