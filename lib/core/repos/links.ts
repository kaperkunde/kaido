import { LIVE } from "@/lib/core/apps/live"
import type { Db } from "@/lib/db"

/**
 * Which apps use which of the organization's repositories. An archived app
 * keeps its links and uses none.
 */

export async function appsUsing(db: Db, repoId: string) {
  const links = await db.appRepo.findMany({
    where: { repoId, app: LIVE },
    orderBy: [{ createdAt: "asc" }, { appId: "asc" }],
    include: { app: true },
  })
  return links.map((link) => link.app)
}

/** Whether they are linked, also when the app is archived. */
export async function appUses(
  db: Db,
  appId: string,
  repoId: string,
): Promise<boolean> {
  const link = await db.appRepo.findUnique({
    where: { appId_repoId: { appId, repoId } },
  })
  return link !== null
}

/** The `where` for the repositories an app uses. */
export const usedBy = (appId: string) => ({
  apps: { some: { appId, app: LIVE } },
})

/** Whether all of these are private. One that is public decides. */
export const allPrivate = (repos: (boolean | null)[]): boolean | null =>
  repos.includes(false)
    ? false
    : repos.length === 0 || repos.includes(null)
      ? null
      : true
