import {
  Bot,
  FolderGit2,
  GitPullRequest,
  Inbox,
  LayoutDashboard,
  Menu,
  Package,
  ScrollText,
  Settings,
  Users,
  Wrench,
  type LucideIcon,
} from "lucide-react"

import { paths } from "@/lib/core/urls"

export type NavItem = {
  href: string
  label: string
  icon: LucideIcon
  /** Shows how many of these wait for you. */
  counts?: keyof Waiting
  /** Lists just those. */
  countHref?: string
}

/** How many of each wait for you. */
export type Waiting = { issues: number; pulls: number }

const ITEMS = {
  overview: {
    href: paths.overview(),
    label: "Overview",
    icon: LayoutDashboard,
  },
  issues: {
    href: paths.issues(),
    label: "Issues",
    icon: Inbox,
    counts: "issues",
  },
  fixRuns: { href: paths.fixRuns(), label: "Fix runs", icon: Wrench },
  pullRequests: {
    href: paths.pullRequests(),
    label: "Pull requests",
    icon: GitPullRequest,
    counts: "pulls",
    countHref: paths.pullsNeedingYou(),
  },
  apps: { href: paths.apps(), label: "Apps", icon: Package },
  repositories: {
    href: paths.repositories(),
    label: "Repositories",
    icon: FolderGit2,
  },
  rules: { href: paths.rules(), label: "Rules", icon: ScrollText },
  reporters: { href: paths.reporters(), label: "Reporters", icon: Users },
  agents: { href: paths.agents(), label: "Agents / MCP", icon: Bot },
  settings: {
    href: paths.settings("organization"),
    label: "Settings",
    icon: Settings,
  },
} satisfies Record<string, NavItem>

export const SIDEBAR_ITEMS: NavItem[] = [
  ITEMS.overview,
  ITEMS.issues,
  ITEMS.pullRequests,
  ITEMS.fixRuns,
  ITEMS.apps,
  ITEMS.repositories,
  ITEMS.rules,
  ITEMS.reporters,
  ITEMS.agents,
]
export const SETTINGS_ITEM: NavItem = ITEMS.settings
export const TAB_ITEMS: NavItem[] = [
  ITEMS.overview,
  ITEMS.issues,
  ITEMS.pullRequests,
  ITEMS.fixRuns,
]
export const MORE_ITEMS: NavItem[] = [
  ITEMS.apps,
  ITEMS.repositories,
  ITEMS.rules,
  ITEMS.reporters,
  ITEMS.agents,
  ITEMS.settings,
]
export const MORE_ICON = Menu

export function isActive(pathname: string, href: string): boolean {
  // Every settings page belongs to the one Settings item.
  const root = href.startsWith("/settings/") ? "/settings" : href
  return pathname === root || pathname.startsWith(`${root}/`)
}
