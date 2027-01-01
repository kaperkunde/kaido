import { LeftBranches } from "@/components/branches/left-branches"
import { NoOrganization } from "@/components/issues/parts"
import { EmptyState } from "@/components/shared/empty-state"
import { PageHeader } from "@/components/shared/page-header"
import { leftBranches } from "@/lib/core/actions/branches"
import { runQuery } from "@/lib/server/action"
import { LEFT_BRANCHES } from "@/lib/strings/branches"

export default async function LeftBranchesPage() {
  const result = await runQuery(leftBranches, {})
  if (!result.ok) {
    return (
      <>
        <PageHeader title={LEFT_BRANCHES.title} />
        <NoOrganization />
      </>
    )
  }
  const { repositories, left } = result
  return (
    <>
      <PageHeader
        title={LEFT_BRANCHES.title}
        description={LEFT_BRANCHES.count(left)}
      />
      {left > 0 && (
        <p className="text-muted-foreground text-sm">{LEFT_BRANCHES.what}</p>
      )}
      {repositories.length > 0 ? (
        <LeftBranches repos={repositories} />
      ) : (
        <EmptyState title={LEFT_BRANCHES.none} />
      )}
    </>
  )
}
