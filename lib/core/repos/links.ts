import { LIVE } from "@/lib/core/apps/live"
import type { Db } from "@/lib/db"
import type { Prisma } from "@/lib/generated/prisma/client"

/**
 * Which apps use which of the organization's repositories. An archived app
 * keeps its links and uses none.
 */

/** The order they were linked in, so that the first one stays the same. */
export const LINKED_FIRST = [
  { createdAt: "asc" },
  { appId: "asc" },
] satisfies Prisma.AppRepoOrderByWithRelationInput[]

export async function appsUsing(db: Db, repoId: string) {
  const links = await db.appRepo.findMany({
    where: { repoId, app: LIVE },
    orderBy: LINKED_FIRST,
    include: { app: true },
  })
  return links.map((link) => link.app)
}

/**
 * The app that gets what arises in the repository itself: always the one linked
 * first, so that the same problem is one issue. Null: no app uses it.
 */
export const appFor = async (db: Db, repoId: string) =>
  (await appsUsing(db, repoId))[0] ?? null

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
