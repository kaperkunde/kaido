import Link from "next/link"

import { WorkCards } from "@/components/cards/work-card"
import { listPullCards } from "@/lib/core/cards/read"
import { paths } from "@/lib/core/urls"
import { getDb } from "@/lib/db"
import { currentOrg, requireAdmin } from "@/lib/server/session"
import { PULLS } from "@/lib/strings/pulls"

import { KeepFresh } from "./keep-fresh"
import { PullNotices } from "./pull-notices"

const SHOWN = 5

/**
 * The open pull requests on the overview: what is ready to merge, then a few of
 * Kaido's and people's. Other ones of bots are only counted. Nothing when
 * nothing is open.
 */
export async function OverviewPulls() {
  const org = await currentOrg(await requireAdmin())
  if (!org) return null
  const result = await listPullCards(getDb(), org.id, { limit: SHOWN })
  const { total, ready, counts, unreadable } = result
  // A repository that could not be read may well have some open.
  if (result.cards.length === 0 && unreadable.length === 0) {
    return <KeepFresh />
  }
  // Bots' come last, so the first ones hold every other one there is room for.
  const shown = result.cards.filter((_, index) => {
    const pull = result.rows[index]!
    return pull.ready || pull.merged || pull.openedBy !== "bots"
  })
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
