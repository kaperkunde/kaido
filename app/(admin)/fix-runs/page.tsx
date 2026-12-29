import {
  CompletedToggle,
  hidesCompleted,
} from "@/components/fix/completed-toggle"
import { FixerCard } from "@/components/cards/show"
import { PauseFixes } from "@/components/fix/fixer-pause"
import { FixRunList } from "@/components/fix/fix-run-list"
import { ArrivalSwitch } from "@/components/review/arrival-switch"
import { PullRunList } from "@/components/pulls/pull-run-list"
import { EmptyState } from "@/components/shared/empty-state"
import { PageHeader } from "@/components/shared/page-header"
import { listFixRuns } from "@/lib/core/actions/fix"
import { getReviewSchedule } from "@/lib/core/actions/review"
import { paths } from "@/lib/core/urls"
import { runQuery } from "@/lib/server/action"
import { listPullRuns } from "@/lib/core/actions/pulls"
import { RUNS } from "@/lib/strings/fix"
import { UI as REVIEW } from "@/lib/strings/review"

export const dynamic = "force-dynamic"

export default async function FixRunsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const active = hidesCompleted(await searchParams)
  const result = await runQuery(listFixRuns, { active, limit: 100 })
  const runs = result.ok ? result.runs : []
  const pulls = await runQuery(listPullRuns, { active, limit: 20 })
  const schedule = await runQuery(getReviewSchedule, {})
  return (
    <>
      <PageHeader
        title={RUNS.title}
        actions={
          <>
            <CompletedToggle path={paths.fixRuns()} hidden={active} />
            <PauseFixes />
          </>
        }
      />
      <FixerCard />
      {schedule.ok && (
        <section className="border-border bg-card rounded-card flex flex-col gap-2 border p-4">
          <ArrivalSwitch on={schedule.onArrival} />
          {!schedule.configured && (
            <p className="text-warning text-sm">{REVIEW.noModel}</p>
          )}
        </section>
      )}
      {runs.length === 0 ? (
        <EmptyState
          title={active ? RUNS.noneUnfinished : RUNS.none}
          description={active ? undefined : RUNS.noneHint}
        />
      ) : (
        <FixRunList runs={runs} />
      )}
      {pulls.ok && pulls.runs.length > 0 && <PullRunList runs={pulls.runs} />}
    </>
  )
}
