import type { ReactNode } from "react"

export function EmptyState({
  title,
  description,
  action,
}: {
  title: ReactNode
  description?: ReactNode
  action?: ReactNode
}) {
  return (
    <div className="border-border bg-card rounded-card flex flex-col items-center gap-3 border px-4 py-10 text-center">
      <h2>{title}</h2>
      {description && (
        <p className="text-muted-foreground max-w-md">{description}</p>
      )}
      {action}
    </div>
  )
}
