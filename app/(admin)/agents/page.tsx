import { EmptyState } from "@/components/shared/empty-state"
import { PageHeader } from "@/components/shared/page-header"

// TODO(seam:admin)
export default function AgentsPage() {
  return (
    <>
      <PageHeader title="Agents and MCP" />
      <EmptyState title="Nothing here yet" />
    </>
  )
}
