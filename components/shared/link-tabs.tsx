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
    <div className="-mx-4 overflow-x-auto px-4 md:mx-0 md:px-0">
      <NavTabsList label={label}>
        {tabs.map((tab, i) => (
          <NavTabsTrigger
            key={tab.href}
            href={tab.href}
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
