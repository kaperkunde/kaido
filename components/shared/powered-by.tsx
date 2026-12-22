import Link from "next/link"

import type { Branding } from "@/lib/core/branding/read"

/** The footer of every public page: the install's link, then Kaido's. */
export function PoweredBy({ branding }: { branding: Branding }) {
  return (
    <footer className="text-muted-foreground flex flex-wrap items-center justify-center gap-x-4 text-xs">
      {branding.footerUrl && /^https?:\/\//i.test(branding.footerUrl) && (
        <a
          href={branding.footerUrl}
          className="inline-flex min-h-11 items-center hover:underline"
        >
          {branding.footerLabel || branding.footerUrl}
        </a>
      )}
      <Link
        href="/about"
        className="inline-flex min-h-11 items-center hover:underline"
      >
        Powered by Kaido
      </Link>
    </footer>
  )
}
