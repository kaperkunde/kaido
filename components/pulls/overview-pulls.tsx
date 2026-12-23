import Link from "next/link"

import { listPullRequests } from "@/lib/core/actions/pulls"
import { paths } from "@/lib/core/urls"
import { runQuery } from "@/lib/server/action"
import { PULLS } from "@/lib/strings/pulls"

import { PullCards } from "./pull-cards"
import { PullNotices } from "./pull-notices"

const SHOWN = 5

/**
 * The open pull requests on the overview: a few of Kaido's and people's, the
 * bots' only counted. Nothing when nothing is open.
 */
export async function OverviewPulls() {
  const result = await runQuery(listPullRequests, { limit: SHOWN })
  if (!result.ok) return null
  const { total, counts, unreadable } = result
  // A repository that could not be read may well have some open.
  if (total === 0 && unreadable.length === 0) return null
  // Bots' come last, so the first ones hold every other one there is room for.
  const shown = result.pullRequests.filter((pull) => pull.openedBy !== "bots")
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
      <PullNotices unreadable={unreadable} />
      <PullCards pulls={shown} />
      {counts.bots > 0 && (
        <p className="text-muted-foreground">{PULLS.botsLine(counts.bots)}</p>
      )}
    </section>
  )
}
