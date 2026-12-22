import { Placeholder } from "@/components/shared/placeholder"

export type RecentFixRunsProps = { orgId: string; limit?: number }

/** The latest runs, on the overview (screen 02). */
// TODO(seam:fixer)
export function RecentFixRuns(_props: RecentFixRunsProps) {
  return <Placeholder label="Recent fix runs" />
}
