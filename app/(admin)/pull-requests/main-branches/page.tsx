import { NoOrganization } from "@/components/issues/parts"
import { MainBranchCards } from "@/components/main/main-branch-cards"
import { KeepFresh } from "@/components/pulls/keep-fresh"
import { EmptyState } from "@/components/shared/empty-state"
import { PageHeader } from "@/components/shared/page-header"
import { mainBranches } from "@/lib/core/actions/main"
import { runQuery } from "@/lib/server/action"
import { MAIN } from "@/lib/strings/main"

export default async function MainBranchesPage() {
  const result = await runQuery(mainBranches, {})
  if (!result.ok) {
    return (
      <>
        <PageHeader title={MAIN.title} />
        <NoOrganization />
      </>
    )
  }
  const { repositories, failing, settled } = result
  return (
    <>
      <PageHeader
        title={MAIN.title}
        description={repositories.length > 0 && MAIN.count(failing, settled)}
      />
      <KeepFresh />
      {repositories.length > 0 ? (
        <MainBranchCards repos={repositories} />
      ) : (
        <EmptyState title={MAIN.noRepos} />
      )}
    </>
  )
}
