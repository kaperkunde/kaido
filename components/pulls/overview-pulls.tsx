import Link from "next/link"

import { WorkCards } from "@/components/cards/work-card"
import { pullCards } from "@/lib/core/cards/read"
import { listOpenPulls } from "@/lib/core/pulls/list"
import { paths } from "@/lib/core/urls"
import { getDb } from "@/lib/db"
import { currentOrg, requireAdmin } from "@/lib/server/session"
import { PULLS } from "@/lib/strings/pulls"

import { KeepFresh } from "./keep-fresh"
import { PullNotices } from "./pull-notices"

const SHOWN = 5

/**
 * The open pull requests on the overview: what is ready to merge, then a few of
 * Kaido's and people's. Other ones of bots are only counted, and what an issue
 * above asks is not here again. Nothing when nothing is open.
 */
export async function OverviewPulls() {
  const org = await currentOrg(await requireAdmin())
  if (!org) return null
  const db = getDb()
  const { all, total, counts, unreadable } = await listOpenPulls(db, org.id)
  // A repository that could not be read may well have some open.
  if (all.length === 0 && unreadable.length === 0) return <KeepFresh />
  const rows = all.filter((pull) => !(pull.needsYou && pull.onIssue))
  const ready = rows.filter((pull) => pull.ready).length
  const shown = await pullCards(
    db,
    org.id,
    rows
      .filter((pull) => pull.ready || pull.merged || pull.openedBy !== "bots")
      .slice(0, SHOWN),
  )
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-3">
        <h2 className="flex items-center gap-2">
          {PULLS.title}
          {total > 0 && (
            <span className="text-muted-foreground text-sm font-normal">
              {PULLS.openCount(total)}
            </span>
          )}
        </h2>
        <Link
          href={paths.pullRequests()}
          className="text-primary inline-flex min-h-11 items-center text-sm font-medium hover:underline"
        >
          {PULLS.all}
        </Link>
      </div>
      <KeepFresh />
      {ready > 0 && <p className="text-success">{PULLS.readyCount(ready)}</p>}
      <PullNotices unreadable={unreadable} />
      <WorkCards cards={shown} />
      {counts.bots > 0 && (
        <p className="text-muted-foreground">{PULLS.botsLine(counts.bots)}</p>
      )}
    </section>
  )
}
