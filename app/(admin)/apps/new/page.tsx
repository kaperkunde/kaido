import { EmptyState } from "@/components/shared/empty-state"
import { PageHeader } from "@/components/shared/page-header"

// TODO(seam:admin)
export default function NewAppPage() {
  return (
    <>
      <PageHeader title="New app" />
      <EmptyState title="Nothing here yet" />
    </>
  )
}
