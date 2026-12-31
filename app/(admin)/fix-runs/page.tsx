import {
  CompletedToggle,
  hidesCompleted,
} from "@/components/fix/completed-toggle"
import { FixerCard } from "@/components/cards/show"
import { PauseFixes } from "@/components/fix/fixer-pause"
import { FixRunList } from "@/components/fix/fix-run-list"
import { ArrivalSwitch } from "@/components/review/arrival-switch"
import { TriageList } from "@/components/review/triage-list"
import { PullRunList } from "@/components/pulls/pull-run-list"
import { EmptyState } from "@/components/shared/empty-state"
import { PageHeader } from "@/components/shared/page-header"
import { listFixRuns } from "@/lib/core/actions/fix"
import {
  getReviewSchedule,
  listTriageSessions,
} from "@/lib/core/actions/review"
import { fixRunViews, pullRunViews, type RunView } from "@/lib/core/state/runs"
import { paths } from "@/lib/core/urls"
import { getDb } from "@/lib/db"
import { runQuery } from "@/lib/server/action"
import { currentOrg, requireAdmin } from "@/lib/server/session"
import { listPullRuns } from "@/lib/core/actions/pulls"
import { RUNS } from "@/lib/strings/fix"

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
  const pullRuns = pulls.ok ? pulls.runs : []
  const org = await currentOrg(await requireAdmin())
  const ids = (rows: { id: string }[]) => rows.map(({ id }) => id)
  const [views, pullViews] = org
    ? await Promise.all([
        fixRunViews(getDb(), org.id, ids(runs)),
        pullRunViews(getDb(), org.id, ids(pullRuns)),
      ])
    : [new Map<string, RunView>(), new Map<string, RunView>()]
  const shown = <T extends { id: string }>(
    rows: T[],
    from: Map<string, RunView>,
  ) =>
    rows.flatMap((row) => {
      const view = from.get(row.id)?.state
      return view ? [{ ...row, view }] : []
    })
  const schedule = await runQuery(getReviewSchedule, {})
  const triage = await runQuery(listTriageSessions, { active, limit: 20 })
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
          {schedule.off && (
            <p className="text-warning text-sm">{schedule.off}</p>
          )}
        </section>
      )}
      {runs.length === 0 ? (
        <EmptyState
          title={active ? RUNS.noneUnfinished : RUNS.none}
          description={active ? undefined : RUNS.noneHint}
        />
      ) : (
        <FixRunList runs={shown(runs, views)} />
      )}
      {triage.ok && triage.sessions.length > 0 && (
        <TriageList sessions={triage.sessions} />
      )}
      {pullRuns.length > 0 && <PullRunList runs={shown(pullRuns, pullViews)} />}
    </>
  )
}
