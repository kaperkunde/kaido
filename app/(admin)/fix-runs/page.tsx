import { FixerPause, PauseFixes } from "@/components/fix/fixer-pause"
import { FixRunList } from "@/components/fix/fix-run-list"
import { PullRunList } from "@/components/pulls/pull-run-list"
import { EmptyState } from "@/components/shared/empty-state"
import { PageHeader } from "@/components/shared/page-header"
import { listFixRuns } from "@/lib/core/actions/fix"
import { runQuery } from "@/lib/server/action"
import { listPullRuns } from "@/lib/core/actions/pulls"
import { RUNS } from "@/lib/strings/fix"

export const dynamic = "force-dynamic"

export default async function FixRunsPage() {
  const result = await runQuery(listFixRuns, { limit: 100 })
  const runs = result.ok ? result.runs : []
  const pulls = await runQuery(listPullRuns, { limit: 20 })
  return (
    <>
      <PageHeader title={RUNS.title} actions={<PauseFixes />} />
      <FixerPause />
      {runs.length === 0 ? (
        <EmptyState title={RUNS.none} description={RUNS.noneHint} />
      ) : (
        <FixRunList runs={runs} />
      )}
      {pulls.ok && pulls.runs.length > 0 && <PullRunList runs={pulls.runs} />}
    </>
  )
}
