import type { ReactNode } from "react"

import { Announcer } from "@/components/shared/announcer"

import { MobileHeader, MobileTabs } from "./mobile-nav"
import { RefreshOnReturn } from "./refresh-on-return"
import { Sidebar, type ShellProps } from "./sidebar"

export function AdminShell({
  children,
  ...props
}: ShellProps & { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh">
      <Sidebar {...props} />
      <div className="flex min-w-0 flex-1 flex-col">
        <MobileHeader {...props} />
        <main className="flex w-full max-w-6xl flex-col gap-4 p-4 pb-[calc(5rem+var(--edge-bottom))] md:p-6">
          {children}
        </main>
        <MobileTabs {...props} />
        <Announcer />
        <RefreshOnReturn />
      </div>
    </div>
  )
}
