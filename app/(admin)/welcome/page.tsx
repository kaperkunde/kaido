import { EmptyState } from "@/components/shared/empty-state"
import { PageHeader } from "@/components/shared/page-header"

// TODO(seam:admin)
export default function WelcomePage() {
  return (
    <>
      <PageHeader title="Welcome" />
      <EmptyState title="Nothing here yet" />
    </>
  )
}
