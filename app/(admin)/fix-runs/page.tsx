import { FixRunList } from "@/components/fix/fix-run-list"
import { EmptyState } from "@/components/shared/empty-state"
import { PageHeader } from "@/components/shared/page-header"
import { listFixRuns } from "@/lib/core/actions/fix"
import { runQuery } from "@/lib/server/action"
import { RUNS } from "@/lib/strings/fix"

export const dynamic = "force-dynamic"

export default async function FixRunsPage() {
  const result = await runQuery(listFixRuns, { limit: 100 })
  const runs = result.ok ? result.runs : []
  return (
    <>
      <PageHeader title={RUNS.title} />
      {runs.length === 0 ? (
        <EmptyState title={RUNS.none} description={RUNS.noneHint} />
      ) : (
        <FixRunList runs={runs} />
      )}
    </>
  )
}
