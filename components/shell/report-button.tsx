"use client"

import { MessageSquareWarning } from "lucide-react"
import Link from "next/link"
import { usePathname } from "next/navigation"

import { paths } from "@/lib/core/urls"
import { kaidoCopy } from "@/lib/strings/trust"

/**
 * Floats over every admin page but the form it leads to. A phone has room for
 * the icon only, above the tabs; the More sheet there has it in words.
 */
export function ReportButton() {
  if (usePathname() === paths.reportKaido()) return null
  return (
    <Link
      href={paths.reportKaido()}
      aria-label={kaidoCopy.link}
      title={kaidoCopy.link}
      className="border-border bg-card text-foreground hover:bg-muted fixed right-4 bottom-[calc(4.5rem+var(--edge-bottom))] z-10 flex size-11 items-center justify-center gap-2 rounded-full border text-sm font-medium shadow-lg md:bottom-4 md:w-auto md:px-4"
    >
      <MessageSquareWarning aria-hidden className="size-5 md:size-4" />
      <span className="hidden md:inline">{kaidoCopy.button}</span>
    </Link>
  )
}
