import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { Db } from "@/lib/db"
import { appNeeds, forgeErrors } from "@/lib/strings/forge"

import {
  APP_EVENTS,
  APP_PERMISSIONS,
  missingPermissions,
  readAppSetup,
} from "./github/app"

/**
 * Whether the install's GitHub App still has what a new one asks for. One made
 * by an older Kaido lacks what came later, and only its owner can add that.
 */

type Missing = {
  kind: "event" | "permission"
  name: string
  label: string
  level: string | null
  cost: string
}

export async function checkGithubSetup(db: Db): Promise<
  Result<{
    app: string
    complete: boolean
    missing: Missing[]
    page: string
  }>
> {
  const app = await db.githubApp.findUnique({ where: { id: "install" } })
  if (!app) return fail("NOT_FOUND", forgeErrors.noApp)
  const setup = await readAppSetup(app)
  if (!setup.ok) return setup
  const { events, permissions, page } = setup
  if (!events || !permissions) {
    return fail("UNAVAILABLE", forgeErrors.appUnclear)
  }
  const missing: Missing[] = [
    // First: GitHub offers some events only with their permission.
    ...missingPermissions(permissions).map((name) => ({
      kind: "permission" as const,
      name,
      level: APP_PERMISSIONS[name],
      ...appNeeds.permissions[name],
    })),
    ...APP_EVENTS.filter((name) => !events.includes(name)).map((name) => ({
      kind: "event" as const,
      name,
      level: null,
      ...appNeeds.events[name],
    })),
  ]
  return ok({ app: app.name, complete: missing.length === 0, missing, page })
}
