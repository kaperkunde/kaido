import type { DbTx } from "@/lib/db"

/**
 * Gives an issue's reports and watchers to another app: reporters are per app,
 * so each gets theirs there.
 */
export async function moveReports(
  tx: DbTx,
  issue: {
    id: string
    reports: { reporterId: string }[]
    watchers: { reporterId: string }[]
  },
  appId: string,
  now: Date,
): Promise<void> {
  const ids = new Set([
    ...issue.reports.map((report) => report.reporterId),
    ...issue.watchers.map((watcher) => watcher.reporterId),
  ])
  for (const oldId of ids) {
    const old = await tx.reporter.findUniqueOrThrow({ where: { id: oldId } })
    const count = issue.reports.filter(
      (report) => report.reporterId === oldId,
    ).length
    const key = { appId, externalId: old.externalId }
    const next = await tx.reporter.upsert({
      where: { appId_externalId: key },
      create: {
        ...key,
        email: old.email,
        emailVerifiedAt: old.emailVerifiedAt,
        forgeLogin: old.forgeLogin,
        trust: old.trust,
        reportCount: count,
        createdAt: now,
        lastSeenAt: old.lastSeenAt,
      },
      update: { reportCount: { increment: count } },
    })
    await tx.reporter.update({
      where: { id: oldId },
      data: { reportCount: { decrement: count } },
    })
    await tx.report.updateMany({
      where: { issueId: issue.id, reporterId: oldId },
      data: { appId, reporterId: next.id },
    })
    await tx.watcher.updateMany({
      where: { issueId: issue.id, reporterId: oldId },
      data: { reporterId: next.id },
    })
  }
}
