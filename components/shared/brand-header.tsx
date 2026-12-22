import Link from "next/link"
import type { ReactNode } from "react"

import type { Branding } from "@/lib/core/branding/read"

/** The install's own logo and name, on public pages and sign-in. */
export function BrandHeader({
  branding,
  subtitle,
}: {
  branding: Branding
  subtitle?: ReactNode
}) {
  return (
    <div className="flex flex-col items-center gap-1">
      <Link href="/" className="flex min-h-11 items-center gap-2.5">
        {branding.logoUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={branding.logoUrl}
            alt=""
            width={36}
            height={36}
            className="size-9 object-contain"
          />
        ) : (
          <span
            aria-hidden
            className="bg-primary text-primary-foreground font-heading flex size-9 items-center justify-center rounded-lg text-lg font-bold"
          >
            {branding.name.slice(0, 1).toUpperCase()}
          </span>
        )}
        <span className="font-heading text-xl font-bold">{branding.name}</span>
      </Link>
      {subtitle && <p className="text-muted-foreground">{subtitle}</p>}
    </div>
  )
}
