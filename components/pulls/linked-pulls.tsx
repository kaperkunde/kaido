import Link from "next/link"

import { StateLine } from "@/components/cards/state-line"
import { listOpenPulls } from "@/lib/core/pulls/list"
import { shortRepo } from "@/lib/core/issues/labels"
import { paths } from "@/lib/core/urls"
import { getDb } from "@/lib/db"
import { requireAdmin } from "@/lib/server/session"
import { PULLS } from "@/lib/strings/pulls"

import { KeepFresh } from "./keep-fresh"

/**
 * The open pull requests of an issue's fix runs, or of one run, and those that
 * they wait for: links only, as the card of the issue asks what they ask. The
 * page has checked that it is the organization's. Nothing when none is open.
 */
export async function LinkedPulls(
  where: { issueId: string } | { fixRunId: string },
) {
  await requireAdmin()
  const db = getDb()
  const runs = await db.fixRun.findMany({
    where: {
      ...("issueId" in where
        ? { issueId: where.issueId }
        : { id: where.fixRunId }),
      OR: [{ prNumber: { not: null } }, { waitingForPull: { not: null } }],
    },
    select: {
      orgId: true,
      repoId: true,
      prNumber: true,
      waitingForPull: true,
    },
  })
  const [first] = runs
  if (!first) return null
  const { all } = await listOpenPulls(db, first.orgId)
  const pulls = all.filter(({ repoId, number }) =>
    runs.some(
      (run) =>
        run.repoId === repoId &&
        (run.prNumber === number || run.waitingForPull === number),
    ),
  )
  if (pulls.length === 0) return null
  return (
    <>
      <KeepFresh />
      <section className="border-border bg-card rounded-card flex flex-col gap-1 border px-4 py-2">
        <h2 className="sr-only">{PULLS.title}</h2>
        <ul className="divide-border divide-y">
          {pulls.map((pull) => (
            <li key={`${pull.repoId} ${pull.number}`}>
              <Link
                href={paths.pull(pull.repoId, pull.number)}
                className="flex min-h-11 flex-wrap items-center justify-between gap-x-4 py-2 hover:underline"
              >
                <span className="text-primary font-semibold wrap-anywhere">
                  {shortRepo(pull.repo)} PR {pull.number}
                </span>
                <StateLine state={pull.state} />
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </>
  )
}
