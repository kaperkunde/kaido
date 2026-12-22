import Link from "next/link"
import type { ReactNode } from "react"

export function PageHeader({
  title,
  description,
  actions,
  back,
}: {
  title: ReactNode
  description?: ReactNode
  actions?: ReactNode
  back?: { href: string; label: string }
}) {
  return (
    <header className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
      <div className="min-w-0">
        {back && (
          <Link
            href={back.href}
            className="text-muted-foreground inline-flex min-h-11 items-center text-sm hover:underline md:min-h-8"
          >
            ← {back.label}
          </Link>
        )}
        <h1>{title}</h1>
        {description && (
          <p className="text-muted-foreground mt-0.5">{description}</p>
        )}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </header>
  )
}
