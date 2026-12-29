"use client"

import { cn } from "@kaperkunde/ui/cn"
import { CountBadge } from "@kaperkunde/ui/badge"
import { MessageSquareWarning } from "lucide-react"
import Image from "next/image"
import Link from "next/link"
import { usePathname } from "next/navigation"

import { signOut } from "@/lib/actions/session"
import { paths } from "@/lib/core/urls"
import { kaidoCopy } from "@/lib/strings/trust"

import {
  isActive,
  SETTINGS_ITEM,
  SIDEBAR_ITEMS,
  type NavItem,
  type Waiting,
} from "./nav"
import { OrgSwitcher, type ShellOrg } from "./org-switcher"

export type ShellProps = {
  orgs: ShellOrg[]
  org: ShellOrg | null
  adminName: string
  waiting: Waiting
  host: string
  version: string
}

function Item({ item, count }: { item: NavItem; count?: number }) {
  const active = isActive(usePathname(), item.href)
  const Icon = item.icon
  const link = (
    <Link
      href={item.href}
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex items-center gap-2.5 rounded-lg px-2.5 py-2 font-medium",
        active
          ? "bg-primary text-primary-foreground"
          : "hover:bg-sidebar-accent",
      )}
    >
      <Icon aria-hidden className="size-4" />
      <span className="flex-1">{item.label}</span>
      {count && !item.countHref ? <CountBadge count={count} /> : null}
    </Link>
  )
  if (!count || !item.countHref) return link
  // Beside the link, not in it: the number leads to just those it counts.
  return (
    <div className="relative">
      {link}
      <Link
        href={item.countHref}
        aria-label={`${item.label}: ${count} need you`}
        className="absolute inset-y-0 right-0 flex min-w-11 items-center justify-end rounded-lg px-2.5"
      >
        <CountBadge count={count} />
      </Link>
    </div>
  )
}

export function Sidebar(props: ShellProps) {
  return (
    <aside className="bg-sidebar text-sidebar-foreground sticky top-0 hidden h-dvh w-56 shrink-0 flex-col gap-3 overflow-y-auto p-3 md:flex">
      <Link href="/overview" className="flex items-center gap-2 px-1 py-1">
        <span className="bg-warning-soft rounded-full p-0.5">
          <Image src="/kaido/logo-96.png" alt="" width={30} height={30} />
        </span>
        <span className="font-heading text-xl font-bold text-white">Kaido</span>
      </Link>
      <OrgSwitcher orgs={props.orgs} current={props.org} tone="sidebar" />
      <nav aria-label="Main" className="flex flex-col gap-0.5">
        {SIDEBAR_ITEMS.map((item) => (
          <Item
            key={item.href}
            item={item}
            count={item.counts && props.waiting[item.counts]}
          />
        ))}
      </nav>
      <div className="mt-auto flex flex-col gap-2">
        <Link
          href={paths.reportKaido()}
          className="hover:bg-sidebar-accent flex items-center gap-2.5 rounded-lg px-2.5 py-2 font-medium"
        >
          <MessageSquareWarning aria-hidden className="size-4" />
          {kaidoCopy.button}
        </Link>
        <Item item={SETTINGS_ITEM} />
        <form action={signOut}>
          <button
            type="submit"
            className="hover:bg-sidebar-accent w-full cursor-pointer rounded-lg px-2.5 py-2 text-left font-medium"
          >
            Sign out
          </button>
        </form>
        <p className="text-sidebar-muted px-2.5 text-xs break-words">
          {props.host}
          <br />v{props.version} · {props.adminName}
        </p>
      </div>
    </aside>
  )
}
