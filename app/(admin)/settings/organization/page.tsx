import { EmptyState } from "@/components/shared/empty-state"
import { PageHeader } from "@/components/shared/page-header"

// TODO(seam:admin)
export default function OrganizationPage() {
  return (
    <>
      <PageHeader title="Organization" />
      <EmptyState title="Nothing here yet" />
    </>
  )
}
