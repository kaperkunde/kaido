"use client"

import { cn } from "@kaperkunde/ui/cn"
import { Check, ChevronsUpDown, Plus } from "lucide-react"
import Link from "next/link"

import { switchOrganization } from "@/lib/actions/session"
import { paths } from "@/lib/core/urls"

export type ShellOrg = { slug: string; name: string }

export function OrgSwitcher({
  orgs,
  current,
  tone,
}: {
  orgs: ShellOrg[]
  current: ShellOrg | null
  tone: "sidebar" | "sheet"
}) {
  return (
    <details
      className={cn(
        "group rounded-lg",
        tone === "sidebar"
          ? "bg-sidebar-accent text-white"
          : "border-border border",
      )}
    >
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 px-3 font-semibold [&::-webkit-details-marker]:hidden">
        <span className="truncate">{current?.name ?? "No organization"}</span>
        <ChevronsUpDown aria-label="Switch organization" className="size-4" />
      </summary>
      <form action={switchOrganization} className="flex flex-col p-1">
        {orgs.map((org) => (
          <button
            key={org.slug}
            type="submit"
            name="slug"
            value={org.slug}
            className="flex min-h-11 cursor-pointer items-center justify-between gap-2 rounded-md px-2 text-left hover:bg-white/10 md:min-h-8"
          >
            <span className="truncate">{org.name}</span>
            {org.slug === current?.slug && <Check className="size-4" />}
          </button>
        ))}
        <Link
          href={paths.welcome()}
          className="flex min-h-11 items-center gap-2 rounded-md px-2 hover:bg-white/10 md:min-h-8"
        >
          <Plus className="size-4" /> New organization
        </Link>
      </form>
    </details>
  )
}
