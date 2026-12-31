import { Card, CardContent } from "@kaperkunde/ui/card"
import Link from "next/link"

import { StateLine } from "@/components/cards/state-line"
import { runInclude, runSummary } from "@/lib/core/fix/read"
import { fixRunViews } from "@/lib/core/state/runs"
import { paths } from "@/lib/core/urls"
import { getDb } from "@/lib/db"
import { requireAdmin } from "@/lib/server/session"
import { OUTSIDE, RUNS } from "@/lib/strings/fix"

import { SessionLink } from "./ran-on"

export type IssueFixRunsProps = { orgId: string; issueId: string }

/** The runs of one issue (screen 08b). Nothing when there are none. */
export async function IssueFixRuns({ orgId, issueId }: IssueFixRunsProps) {
  await requireAdmin()
  const db = getDb()
  const rows = await db.fixRun.findMany({
    where: { orgId, issueId },
    orderBy: [{ createdAt: "desc" }, { number: "desc" }],
    include: runInclude,
  })
  if (rows.length === 0) return null
  const views = await fixRunViews(
    db,
    orgId,
    rows.map(({ id }) => id),
  )
  return (
    <Card>
      <CardContent className="flex flex-col gap-2">
        <h2>
          {RUNS.issueRuns} · {rows.length}
        </h2>
        <ul className="flex flex-col">
          {rows.map(runSummary).map((run) => (
            <li
              key={run.id}
              className="border-border flex flex-wrap items-center gap-x-4 border-t first:border-0"
            >
              <Link
                href={paths.fixRun(run.id)}
                className="flex min-h-11 grow basis-60 flex-wrap items-center justify-between gap-2 py-2 hover:underline"
              >
                <span className="min-w-0 break-all">
                  {RUNS.run} #{run.number} · {run.repo}
                </span>
                <StateLine state={views.get(run.id)!.state} />
                {run.waitsOutside && (
                  // The session's own words: plain text only.
                  <span className="text-muted-foreground w-full text-sm break-words">
                    {OUTSIDE.line(run.waitsOutside.note)}
                  </span>
                )}
              </Link>
              {(run.sessionUrl || run.ranOn) && (
                <span className="py-2.5">
                  <SessionLink {...run} />
                </span>
              )}
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  )
}
