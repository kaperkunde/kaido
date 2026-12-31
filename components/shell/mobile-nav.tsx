"use client"

import { Dialog, DialogContent, DialogTitle } from "@kaperkunde/ui/dialog"
import { cn } from "@kaperkunde/ui/cn"
import { MessageSquareWarning } from "lucide-react"
import Image from "next/image"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { useState } from "react"

import { signOut } from "@/lib/actions/session"
import { paths } from "@/lib/core/urls"
import { kaidoCopy } from "@/lib/strings/trust"

import { isActive, MORE_ICON, MORE_ITEMS, TAB_ITEMS } from "./nav"
import { OrgSwitcher } from "./org-switcher"
import type { ShellProps } from "./sidebar"

const TAB =
  "relative flex min-h-14 flex-col items-center justify-center gap-0.5 text-center text-xs font-medium"
const ROW =
  "flex min-h-11 w-full items-center gap-3 rounded-lg px-2 font-medium"

export function MobileHeader({ org, adminName }: ShellProps) {
  return (
    <header className="bg-sidebar flex items-center gap-2 px-4 pt-[calc(0.5rem+env(safe-area-inset-top,0px))] pb-2 text-white md:hidden">
      <span className="bg-warning-soft rounded-full p-0.5">
        <Image src="/kaido/logo-96.png" alt="" width={26} height={26} />
      </span>
      <span className="font-heading text-lg font-bold">Kaido</span>
      <span className="text-sidebar-foreground ml-auto truncate">
        {org?.name}
      </span>
      {/* Beside the page, not over it: a card has buttons down to its edge. */}
      <Link
        href={paths.reportKaido()}
        aria-label={kaidoCopy.link}
        title={kaidoCopy.link}
        className="hover:bg-sidebar-accent -my-1.5 flex size-11 shrink-0 items-center justify-center rounded-full"
      >
        <MessageSquareWarning aria-hidden className="size-5" />
      </Link>
      <span
        title={adminName}
        className="bg-sidebar-accent flex size-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold"
      >
        {adminName.slice(0, 1).toUpperCase()}
      </span>
    </header>
  )
}

export function MobileTabs(props: ShellProps) {
  const pathname = usePathname()
  const [open, setOpen] = useState(false)
  // A link in the sheet navigates; the sheet closes with it.
  const [seen, setSeen] = useState(pathname)
  if (seen !== pathname) {
    setSeen(pathname)
    setOpen(false)
  }
  const More = MORE_ICON
  const inMore = MORE_ITEMS.some((item) => isActive(pathname, item.href))

  return (
    <>
      <nav
        aria-label="Main"
        className="border-border bg-card pb-safe fixed inset-x-0 bottom-0 z-20 grid grid-cols-5 border-t md:hidden"
      >
        {TAB_ITEMS.map((item) => {
          const active = isActive(pathname, item.href)
          const Icon = item.icon
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                TAB,
                active ? "text-primary" : "text-muted-foreground",
              )}
            >
              <Icon aria-hidden className="size-5" />
              {item.label}
              {item.counts && props.waiting[item.counts] > 0 && (
                <span className="bg-primary text-primary-foreground absolute top-1 left-1/2 ml-2 rounded-full px-1.5 text-[10px] font-semibold">
                  {props.waiting[item.counts]}
                </span>
              )}
            </Link>
          )
        })}
        <button
          type="button"
          aria-haspopup="dialog"
          onClick={() => setOpen(true)}
          className={cn(
            TAB,
            "cursor-pointer",
            inMore ? "text-primary" : "text-muted-foreground",
          )}
        >
          <More aria-hidden className="size-5" />
          More
        </button>
      </nav>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogTitle className="sr-only">More</DialogTitle>
          <OrgSwitcher orgs={props.orgs} current={props.org} tone="sheet" />
          <ul>
            {MORE_ITEMS.map((item) => {
              const Icon = item.icon
              return (
                <li key={item.href}>
                  <Link href={item.href} className={cn(ROW, "hover:bg-muted")}>
                    <Icon aria-hidden className="size-4" />
                    {item.label}
                  </Link>
                </li>
              )
            })}
          </ul>
          <form action={signOut}>
            <button type="submit" className={cn(ROW, "cursor-pointer")}>
              Sign out
            </button>
          </form>
          <Link
            href={paths.reportKaido()}
            className={cn(ROW, "text-muted-foreground hover:bg-muted text-sm")}
          >
            {kaidoCopy.link}
          </Link>
          <p className="text-muted-foreground text-xs">
            {props.host} · v{props.version}
          </p>
        </DialogContent>
      </Dialog>
    </>
  )
}
