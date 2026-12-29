import { Card, CardContent } from "@kaperkunde/ui/card"
import Link from "next/link"

import { runInclude, runSummary } from "@/lib/core/fix/read"
import { fixRunViews } from "@/lib/core/state/runs"
import { paths } from "@/lib/core/urls"
import { getDb } from "@/lib/db"
import { requireAdmin } from "@/lib/server/session"
import { RUNS } from "@/lib/strings/fix"

import { FixRunList } from "./fix-run-list"

export type RecentFixRunsProps = { orgId: string; limit?: number }

/** The latest runs, on the overview (screen 02). */
export async function RecentFixRuns({ orgId, limit = 5 }: RecentFixRunsProps) {
  await requireAdmin()
  const db = getDb()
  const rows = await db.fixRun.findMany({
    where: { orgId },
    orderBy: [{ createdAt: "desc" }, { number: "desc" }],
    take: limit,
    include: runInclude,
  })
  const views = await fixRunViews(
    db,
    orgId,
    rows.map(({ id }) => id),
  )
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-3">
        <h2>{RUNS.recent}</h2>
        {rows.length > 0 && (
          <Link
            href={paths.fixRuns()}
            className="text-primary inline-flex min-h-11 items-center text-sm font-medium hover:underline"
          >
            {RUNS.all}
          </Link>
        )}
      </div>
      {rows.length === 0 ? (
        <Card>
          <CardContent>
            <p className="text-muted-foreground">{RUNS.noneHint}</p>
          </CardContent>
        </Card>
      ) : (
        <FixRunList
          runs={rows.map((row) => ({
            ...runSummary(row),
            view: views.get(row.id)!.state,
          }))}
        />
      )}
    </section>
  )
}
