import { EmptyState } from "@/components/shared/empty-state"
import { PageHeader } from "@/components/shared/page-header"

// TODO(seam:review)
export default function IssuesPage() {
  return (
    <>
      <PageHeader title="Issues" />
      <EmptyState title="Nothing here yet" />
    </>
  )
}
