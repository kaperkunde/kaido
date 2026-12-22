import type { Db } from "@/lib/db"

/** Which apps use which of the organization's repositories. */

export async function appsUsing(db: Db, repoId: string) {
  const links = await db.appRepo.findMany({
    where: { repoId },
    orderBy: [{ createdAt: "asc" }, { appId: "asc" }],
    include: { app: true },
  })
  return links.map((link) => link.app)
}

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
export const usedBy = (appId: string) => ({ apps: { some: { appId } } })
