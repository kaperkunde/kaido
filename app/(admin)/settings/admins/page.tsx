import { EmptyState } from "@/components/shared/empty-state"
import { PageHeader } from "@/components/shared/page-header"

// TODO(seam:admin)
export default function AdminsPage() {
  return (
    <>
      <PageHeader title="Admins" />
      <EmptyState title="Nothing here yet" />
    </>
  )
}
