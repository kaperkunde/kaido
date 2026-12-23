import { fail, type Result } from "@kaperkunde/next-kit"

import { createApp } from "@/lib/core/apps/apps"
import type { Db } from "@/lib/db"
import { removalStrings } from "@/lib/strings/admin"
import { kaidoCopy } from "@/lib/strings/trust"

import { createRequest } from "./request"

/**
 * Kaido as an app of its own install, for what its admins report about Kaido.
 * There is one, made with the first report, so nobody gets it unasked.
 */

/** How it is known. An app's slug never changes, unlike its name. */
export const KAIDO_APP_SLUG = "kaido"

/**
 * Where a report about Kaido goes: the app, also one an admin made by hand, or
 * the first organization while there is none. Null without an organization.
 */
export async function kaidoHome(db: Db) {
  const app = await db.app.findFirst({
    where: { slug: KAIDO_APP_SLUG },
    orderBy: [
      { archivedAt: { sort: "asc", nulls: "first" } },
      { createdAt: "asc" },
    ],
    select: {
      slug: true,
      name: true,
      archivedAt: true,
      org: { select: { id: true, slug: true, name: true } },
      repos: { select: { repo: { select: { fixingEnabled: true } } } },
    },
  })
  if (app) {
    return {
      org: app.org,
      app: {
        slug: app.slug,
        name: app.name,
        archived: app.archivedAt !== null,
      },
      fixing: app.repos.some(({ repo }) => repo.fixingEnabled),
    }
  }
  const org = await db.organization.findFirst({
    orderBy: { createdAt: "asc" },
    select: { id: true, slug: true, name: true },
  })
  return org && { org, app: null, fixing: false }
}

/** Files it as an admin's request, whichever organization they look at. */
export async function reportKaidoProblem(
  db: Db,
  input: Omit<Parameters<typeof createRequest>[1], "orgId" | "app">,
): Promise<Result<{ number: number; organization: string }>> {
  const home = await kaidoHome(db)
  if (!home) return fail("NOT_FOUND", "Create an organization first.")
  if (home.app?.archived) {
    return fail("CONFLICT", removalStrings.archivedFirst(home.app.name))
  }
  if (!home.app) {
    const made = await createApp(db, home.org.id, {
      name: kaidoCopy.appName,
      slug: KAIDO_APP_SLUG,
    })
    // Taken: another admin's first report made it just now.
    if (!made.ok && made.code !== "CONFLICT") return made
  }
  const filed = await createRequest(db, {
    ...input,
    orgId: home.org.id,
    app: KAIDO_APP_SLUG,
  })
  return filed.ok ? { ...filed, organization: home.org.slug } : filed
}
