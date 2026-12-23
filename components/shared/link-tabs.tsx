"use client"

import { NavTabsList, NavTabsTrigger } from "@kaperkunde/ui/nav-tabs"
import { usePathname } from "next/navigation"

/** Tabs that are pages. The first tab is active on its exact path only. */
export function LinkTabs({
  label,
  tabs,
}: {
  label: string
  tabs: { href: string; label: string }[]
}) {
  const pathname = usePathname()
  return (
    // Wraps on a phone: a tab scrolled off the edge is one nobody finds.
    <div>
      <NavTabsList label={label} className="md:h-control-md h-auto flex-wrap">
        {tabs.map((tab, i) => (
          <NavTabsTrigger
            key={tab.href}
            href={tab.href}
            className="min-h-11 md:min-h-0"
            active={
              pathname === tab.href ||
              (i > 0 && pathname.startsWith(`${tab.href}/`))
            }
          >
            {tab.label}
          </NavTabsTrigger>
        ))}
      </NavTabsList>
    </div>
  )
}
