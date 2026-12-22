import { EmptyState } from "@/components/shared/empty-state"
import { PageHeader } from "@/components/shared/page-header"

// TODO(seam:review)
export default function IssuePage() {
  return (
    <>
      <PageHeader title="Issue" />
      <EmptyState title="Nothing here yet" />
    </>
  )
}
