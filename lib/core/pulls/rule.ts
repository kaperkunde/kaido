import { LIVE } from "@/lib/core/apps/live"
import type { Db } from "@/lib/db"

/** The team's rule for what the fixer does with open pull requests. */

export const DEFAULT_PULL_RULE = `Work on open pull requests with failing checks or conflicts. Find the cause and get them green. Leave drafts alone.

Merging and closing, where Kaido may do that by itself:
- Renovate and other dependency bots: merge patch and minor updates, lock file maintenance and updates of development tools. Read the release notes and the diff first.
- Leave a major update for a person, and any update whose release notes name a breaking change or a migration that touches this code.
- Leave an update for a person when it adds a dependency, or changes how the app is built, deployed or signed in to.
- Do not close Renovate's pull requests: Renovate closes what is out of date itself, and does not offer again what somebody else closed.
- Close another bot's pull request only when its base branch already has the change, or a newer pull request replaces it.
- Leave every pull request of a person for a person.`

/** As long as a repository's instructions for the fixer. */
export const PULL_RULE_MAX = 4000

/** What holds: the stored words, or the default where there are none. */
export const effectiveRule = (stored: string) =>
  stored.trim() || DEFAULT_PULL_RULE

/** Line ends as the forms and MCP both send them. */
export const cleanRule = (written: string) =>
  written.replace(/\r\n/g, "\n").trim()

/** What is stored: nothing for the default, so a new default reaches it. */
export function storedRule(written: string): string {
  const rule = cleanRule(written)
  return rule === DEFAULT_PULL_RULE ? "" : rule
}

export type AppRule = { app: string; rule: string }

/** What the apps that use a repository add to the organization's rule. */
export async function appRules(db: Db, repoId: string): Promise<AppRule[]> {
  const apps = await db.app.findMany({
    where: { ...LIVE, repos: { some: { repoId } }, pullRule: { not: "" } },
    orderBy: { slug: "asc" },
    select: { name: true, pullRule: true },
  })
  return apps.map((app) => ({ app: app.name, rule: app.pullRule }))
}
